const test = require('node:test');
const assert = require('node:assert/strict');
const { processDueReminders, processUntrackedDeadlineNudges } = require('../src/services/reminderScheduler');
const supabase = require('../src/db/client');

test('processDueReminders rings Twersky app via FCM when conditions.ring_app is true', async () => {
  const dueReminder = {
    id: 'rem-ring-1',
    topic: 'Buy data for night plan',
    course_code: null,
    deadline_id: null,
    schedule_type: 'one_shot',
    next_run_at: '2026-12-06T22:49:00.000Z',
    run_count: 0,
    max_runs: 1,
    conditions: { stop_when_done: true, ring_app: true },
    status: 'active',
    target_chat_id: null
  };

  const origFrom = supabase.from.bind(supabase);
  const pushCalls = [];
  const waCalls = [];

  supabase.from = (table) => {
    if (table === 'reminders') {
      return {
        select() { return this; },
        eq() { return this; },
        not() { return this; },
        lte() { return Promise.resolve({ data: [dueReminder], error: null }); },
        update() { return { eq() { return Promise.resolve({ error: null }); } }; }
      };
    }
    if (table === 'alert_recipients') {
      return {
        select() { return this; },
        eq() { return this; },
        then(resolve) {
          return resolve({
            data: [{ id: 'rec-1', fcm_token: 'fcm-tok-1', role: 'receiver', is_active: true }],
            error: null
          });
        }
      };
    }
    return origFrom(table);
  };

  try {
    const stats = await processDueReminders({
      now: new Date('2026-12-06T22:49:05.000Z'),
      sendTextMessageFn: async (to, text) => { waCalls.push({ to, text }); },
      sendPushFn: async (payload) => { pushCalls.push(payload); return { success: true, messageId: 'm1' }; }
    });

    assert.equal(stats.sent, 1);
    assert.equal(stats.app_rings, 1);
    assert.equal(waCalls.length, 1);
    assert.equal(pushCalls.length, 1);
    assert.equal(pushCalls[0].fcmToken, 'fcm-tok-1');
    assert.equal(pushCalls[0].data.type, 'impromptu_alarm');
    assert.equal(pushCalls[0].data.title, 'Buy data for night plan');
    assert.equal(pushCalls[0].data.course_code, 'REMINDER');
  } finally {
    supabase.from = origFrom;
  }
});

test('processUntrackedDeadlineNudges skips pending deadlines that already have a linked reminder', async () => {
  const sentMessages = [];
  const mockDb = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        lte() { return this; },
        order() {
          return Promise.resolve({
            data: [
              { id: 'dl-tracked', course_code: 'CTVET', title: 'CTVET', status: 'pending' },
              { id: 'dl-untracked', course_code: 'EEE 321', title: 'EEE 321', status: 'pending' }
            ],
            error: null
          });
        },
        in() {
          return Promise.resolve({
            data: [{ deadline_id: 'dl-tracked' }],
            error: null
          });
        },
        maybeSingle() {
          return Promise.resolve({ data: null, error: null });
        },
        update() {
          return { eq() { return Promise.resolve({ error: null }); } };
        }
      };
    }
  };

  const res = await processUntrackedDeadlineNudges({
    supabaseClient: mockDb,
    sendTextMessageFn: async (to, text) => { sentMessages.push({ to, text }); }
  });

  assert.equal(res.nudged, 1);
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('EEE 321'));
  assert.ok(!sentMessages[0].text.includes('CTVET'));
});
