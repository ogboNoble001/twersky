require('dotenv').config();
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const deadlines = require('../src/tools/deadlines');
const reminders = require('../src/tools/reminders');
const { processDueReminders } = require('../src/services/reminderScheduler');

const RUN_ID = Date.now();
const createdDeadlineIds = [];
const createdReminderIds = [];

async function cleanup() {
  if (createdReminderIds.length > 0) {
    await supabase.from('reminders').delete().in('id', createdReminderIds);
  }
  if (createdDeadlineIds.length > 0) {
    await supabase.from('deadlines').delete().in('id', createdDeadlineIds);
  }
}

async function run() {
  console.log(`[Test] Starting Phase 3 Deadlines & Reminders tests (RUN_ID=${RUN_ID})...`);

  try {
    // 1. Flat independent deadlines: GET 201 Report vs GET 201 Assignment
    console.log('1. Testing flat independent deadlines...');
    const initialDue = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const d1Res = await deadlines.create_deadline({
      title: `GET 201 Report (${RUN_ID})`,
      course_code: 'GET 201',
      type: 'report',
      details: 'Submit printed report',
      due_at: initialDue,
      date_text: 'In 3 days'
    });
    assert.equal(d1Res.success, true, d1Res.error);
    createdDeadlineIds.push(d1Res.deadline.id);
    assert.equal(d1Res.deadline.type, 'report');
    assert.equal(d1Res.deadline.date_text, 'In 3 days');
    assert.equal(d1Res.deadline.deadline_text, 'In 3 days');
    assert.ok(d1Res.deadline.deadline_timestamp);

    const d2Res = await deadlines.create_deadline({
      title: `GET 201 Assignment (${RUN_ID})`,
      course_code: 'GET 201',
      type: 'assignment',
      due_at: initialDue,
      date_text: 'In 3 days'
    });
    assert.equal(d2Res.success, true, d2Res.error);
    createdDeadlineIds.push(d2Res.deadline.id);
    assert.notEqual(d1Res.deadline.id, d2Res.deadline.id);

    const searchRes = await deadlines.search_deadlines({ query: String(RUN_ID) });
    assert.equal(searchRes.success, true);
    assert.equal(searchRes.deadlines.length, 2);

    // 2. Linked & standalone reminders (interval, fixed_times, relative_offset, one_shot)
    console.log('2. Testing unified reminders (all 4 schedule types)...');
    const relRes = await reminders.create_reminder({
      topic: `GET 201 Report 1-day reminder (${RUN_ID})`,
      schedule_type: 'relative_offset',
      deadline_id: d1Res.deadline.id,
      relative_offset_minutes: 1440
    });
    assert.equal(relRes.success, true, relRes.error);
    createdReminderIds.push(relRes.reminder.id);
    assert.equal(relRes.reminder.is_standalone, false);
    const expectedRelMs = new Date(initialDue).getTime() - 1440 * 60 * 1000;
    assert.equal(new Date(relRes.reminder.next_run_at).getTime(), expectedRelMs);

    const fixedRes = await reminders.create_reminder({
      topic: `Fixed times study reminder (${RUN_ID})`,
      schedule_type: 'fixed_times',
      fixed_times: ['08:00', '20:00'],
      timezone: 'Africa/Lagos'
    });
    assert.equal(fixedRes.success, true, fixedRes.error);
    createdReminderIds.push(fixedRes.reminder.id);
    assert.equal(fixedRes.reminder.is_standalone, true);
    assert.ok(fixedRes.reminder.next_run_at);

    // 3. Deadline due_at shift auto-reschedules relative_offset reminder
    console.log('3. Testing due_at shift cascading to relative_offset reminder...');
    const shiftedDue = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const updD1 = await deadlines.update_deadline({
      id: d1Res.deadline.id,
      due_at: shiftedDue,
      date_text: 'In 5 days'
    });
    assert.equal(updD1.success, true, updD1.error);
    assert.equal(updD1.reminder_reschedule.updated_count, 1);

    const relAfterShift = await reminders.get_reminder({ id: relRes.reminder.id });
    const expectedShiftedRelMs = new Date(shiftedDue).getTime() - 1440 * 60 * 1000;
    assert.equal(new Date(relAfterShift.reminder.next_run_at).getTime(), expectedShiftedRelMs);

    // 4. Pause / Resume / Reschedule
    console.log('4. Testing pause, resume, reschedule...');
    const paused = await reminders.pause_reminder({ id: fixedRes.reminder.id });
    assert.equal(paused.reminder.status, 'paused');
    const resumed = await reminders.resume_reminder({ id: fixedRes.reminder.id });
    assert.equal(resumed.reminder.status, 'active');

    // 5. set_deadline_status('done') auto-completes linked reminders (and leaves d2 untouched!)
    console.log('5. Testing set_deadline_status("done") cascading...');
    const doneRes = await deadlines.set_deadline_status(d1Res.deadline.id, 'done');
    assert.equal(doneRes.success, true, doneRes.error);
    assert.equal(doneRes.deadline.status, 'done');
    assert.equal(doneRes.reminders_updated, 1);

    const relAfterDone = await reminders.get_reminder({ id: relRes.reminder.id });
    assert.equal(relAfterDone.reminder.status, 'completed');
    assert.equal(relAfterDone.reminder.is_done, true);

    const d2Check = await deadlines.get_deadline({ id: d2Res.deadline.id });
    assert.equal(d2Check.deadline.status, 'active', 'Flat sibling deadline must remain active');

    // 6. processDueReminders execution with mocked sender (interval + max_runs + one_shot + snooze)
    console.log('6. Testing processDueReminders execution...');
    const pastIso = new Date(Date.now() - 60 * 1000).toISOString();
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const intRem = await reminders.create_reminder({
      topic: `Interval max_runs test (${RUN_ID})`,
      schedule_type: 'interval',
      interval_minutes: 30,
      next_run_at: pastIso,
      max_runs: 1,
      target_chat_id: '2348000000999@c.us'
    });
    assert.equal(intRem.success, true, intRem.error);
    createdReminderIds.push(intRem.reminder.id);

    const oneShotRem = await reminders.create_reminder({
      topic: `One-shot test (${RUN_ID})`,
      schedule_type: 'one_shot',
      next_run_at: pastIso,
      target_chat_id: '2348000000999@c.us'
    });
    assert.equal(oneShotRem.success, true, oneShotRem.error);
    createdReminderIds.push(oneShotRem.reminder.id);

    const snoozedRem = await reminders.create_reminder({
      topic: `Snoozed test (${RUN_ID})`,
      schedule_type: 'interval',
      interval_minutes: 60,
      next_run_at: pastIso,
      target_chat_id: '2348000000999@c.us'
    });
    createdReminderIds.push(snoozedRem.reminder.id);
    await supabase.from('reminders').update({ snoozed_until: futureIso }).eq('id', snoozedRem.reminder.id);

    const sentMessages = [];
    await processDueReminders({
      reminderIds: [intRem.reminder.id, oneShotRem.reminder.id, snoozedRem.reminder.id],
      sendTextMessageFn: async (chatId, text) => {
        sentMessages.push({ chatId, text });
      }
    });

    assert.ok(sentMessages.some(m => m.text.includes(`Interval max_runs test (${RUN_ID})`)));
    assert.ok(sentMessages.some(m => m.text.includes(`One-shot test (${RUN_ID})`)));
    assert.ok(!sentMessages.some(m => m.text.includes(`Snoozed test (${RUN_ID})`)));

    const intAfter = await reminders.get_reminder({ id: intRem.reminder.id });
    assert.equal(intAfter.reminder.run_count, 1);
    assert.equal(intAfter.reminder.status, 'expired');
    assert.equal(intAfter.reminder.is_stopped, true);

    const oneShotAfter = await reminders.get_reminder({ id: oneShotRem.reminder.id });
    assert.equal(oneShotAfter.reminder.run_count, 1);
    assert.equal(oneShotAfter.reminder.status, 'completed');
    assert.equal(oneShotAfter.reminder.is_done, true);

    const snoozedAfter = await reminders.get_reminder({ id: snoozedRem.reminder.id });
    assert.equal(snoozedAfter.reminder.run_count, 0);
    assert.equal(snoozedAfter.reminder.status, 'active');

    console.log('[Test] ALL PHASE 3 TESTS PASSED!');
  } finally {
    await cleanup();
    console.log('[Test] Cleaned up test rows.');
  }
}

run().catch(err => {
  console.error('[Test] FAILED:', err);
  process.exit(1);
});
