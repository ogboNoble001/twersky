const cron = require('node-cron');
const axios = require('axios');
const supabase = require('../db/client');
const { sendTextMessage } = require('./waha');
const impromptuService = require('../services/impromptuService');
const fcm = require('./fcm');
const { computeNextRunAt, syncLegacyFlags } = require('../tools/reminders');
require('dotenv').config();

const OWNER_PHONE = process.env.USER_PHONE_NUMBER || '2349150573885';

/**
 * Calculates dynamic escalating interval in minutes based on time left until deadline.
 * >48h  → every 24h (or base interval, min 12h)
 * 24–48h → every 6h
 * 6–24h  → every 2h
 * <6h    → every 30 min
 * past   → daily follow-up
 */
function calculateEscalatingInterval(baseIntervalMinutes, deadlineTimestamp) {
  if (!deadlineTimestamp) {
    return baseIntervalMinutes || 60;
  }

  const now = Date.now();
  const deadline = new Date(deadlineTimestamp).getTime();
  const hoursRemaining = (deadline - now) / (1000 * 60 * 60);

  if (hoursRemaining > 48) {
    return Math.max(baseIntervalMinutes || 1440, 720);
  } else if (hoursRemaining > 24) {
    return 360;
  } else if (hoursRemaining > 6) {
    return 120;
  } else if (hoursRemaining > 0) {
    return 30;
  } else {
    return 1440;
  }
}

/**
 * Main tick: processes all active reminders in `public.reminders` whose next_run_at is now or past.
 * Supports interval, fixed_times, relative_offset, one_shot, snoozed_until, max_runs, and stop_when_done.
 * @param {object} [options]
 * @param {function} [options.sendTextMessageFn] - Optional sender override for local testing
 * @param {Date|string} [options.now] - Optional reference clock for testing
 */
async function processDueReminders(options = {}) {
  const stats = { processed: 0, sent: 0, app_rings: 0, completed: 0, expired: 0, skipped: 0 };
  const sendFn = options.sendTextMessageFn || sendTextMessage;
  const sendPushFn = options.sendPushFn || fcm.sendDataPush;
  const db = options.supabaseClient || supabase;
  const nowDate = options.now ? new Date(options.now) : new Date();
  const nowIso = nowDate.toISOString();

  try {
    let query = supabase
      .from('reminders')
      .select('*')
      .eq('status', 'active')
      .eq('is_done', false)
      .eq('is_stopped', false)
      .lte('next_run_at', nowIso);

    if (Array.isArray(options.reminderIds) && options.reminderIds.length > 0) {
      query = query.in('id', options.reminderIds);
    }

    const { data: dueReminders, error } = await query;

    if (error || !dueReminders || dueReminders.length === 0) {
      return stats;
    }

    // Respect snoozed_until
    const actionable = dueReminders.filter(
      r => !r.snoozed_until || new Date(r.snoozed_until).getTime() <= nowDate.getTime()
    );
    if (actionable.length === 0) {
      stats.skipped = dueReminders.length;
      return stats;
    }

    console.log(`[Scheduler] Found ${actionable.length} reminder(s) due.`);

    const { data: prefRow } = await supabase
      .from('monitored_chats')
      .select('name')
      .eq('chat_id', 'user_preferences')
      .maybeSingle();

    let userPreferences = { use_name: false, target_chat: null };
    if (prefRow && prefRow.name) {
      try { userPreferences = { ...userPreferences, ...JSON.parse(prefRow.name) }; } catch (e) {}
    }

    const defaultTargetChat =
      userPreferences.target_chat || (OWNER_PHONE.includes('@') ? OWNER_PHONE : `${OWNER_PHONE}@c.us`);

    for (const reminder of actionable) {
      stats.processed += 1;
      let linkedDeadline = null;

      if (reminder.deadline_id) {
        const { data: dl } = await supabase
          .from('deadlines')
          .select('*')
          .eq('id', reminder.deadline_id)
          .maybeSingle();
        linkedDeadline = dl || null;

        if (linkedDeadline && linkedDeadline.status === 'done' && reminder.conditions?.stop_when_done !== false) {
          await supabase
            .from('reminders')
            .update({ status: 'completed', ...syncLegacyFlags('completed') })
            .eq('id', reminder.id);
          stats.completed += 1;
          stats.skipped += 1;
          continue;
        }

        if (linkedDeadline && ['cancelled', 'stopped', 'dismissed'].includes(linkedDeadline.status)) {
          await supabase
            .from('reminders')
            .update({ status: 'stopped', ...syncLegacyFlags('stopped') })
            .eq('id', reminder.id);
          stats.skipped += 1;
          continue;
        }
      }

      if (reminder.max_runs !== null && reminder.max_runs !== undefined && (reminder.run_count || 0) >= reminder.max_runs) {
        await supabase
          .from('reminders')
          .update({ status: 'expired', ...syncLegacyFlags('expired') })
          .eq('id', reminder.id);
        stats.expired += 1;
        stats.skipped += 1;
        continue;
      }

      const courseCode = reminder.course_code || linkedDeadline?.course_code || null;
      const coursePrefix = courseCode ? `[${courseCode}] ` : '';
      const detailLine = linkedDeadline?.details ? `\n\nDetails: ${linkedDeadline.details}` : '';
      const deadlineText = linkedDeadline?.date_text || linkedDeadline?.deadline_text;
      const deadlineLine = deadlineText && deadlineText !== 'not stated' ? `\n\nDeadline: ${deadlineText}.` : '';

      const reminderText =
        `Reminder: ${coursePrefix}${reminder.topic}` +
        detailLine +
        deadlineLine +
        `\n\nReply "done" when finished, or "stop" to pause reminders for this.`;

      const destChat = reminder.target_chat_id || defaultTargetChat;
      try {
        await sendFn(destChat, reminderText);
        stats.sent += 1;
        console.log(`[Scheduler] Reminder sent to ${destChat} for "${reminder.topic}".`);
      } catch (sendErr) {
        console.error(`[Scheduler] Failed to send reminder ${reminder.id}:`, sendErr.message);
      }

      if (reminder.conditions?.ring_app) {
        try {
          const { data: receivers } = await db
            .from('alert_recipients')
            .select('id, fcm_token')
            .eq('is_active', true)
            .eq('role', 'receiver');

          for (const rec of receivers || []) {
            if (!rec.fcm_token) continue;
            const pushRes = await sendPushFn({
              fcmToken: rec.fcm_token,
              data: {
                type: 'impromptu_alarm',
                session_id: `rem-${reminder.id}-${nowDate.getTime()}`,
                title: reminder.topic,
                course_code: courseCode || 'REMINDER',
                due_at: reminder.next_run_at || nowIso,
                details: linkedDeadline?.details || 'Personal Twersky Alarm'
              },
              priority: 'high'
            });
            if (!pushRes?.skipped && !pushRes?.error) {
              stats.app_rings += 1;
            }
          }
        } catch (ringErr) {
          console.error(`[Scheduler] Failed to ring app for reminder ${reminder.id}:`, ringErr.message);
        }
      }

      const newRunCount = (reminder.run_count || 0) + 1;
      let nextStatus = 'active';
      let nextRunAt = null;

      if (reminder.schedule_type === 'one_shot' || reminder.schedule_type === 'relative_offset') {
        nextStatus = 'completed';
        stats.completed += 1;
      } else if (reminder.max_runs !== null && reminder.max_runs !== undefined && newRunCount >= reminder.max_runs) {
        nextStatus = 'expired';
        stats.expired += 1;
      } else {
        nextRunAt = computeNextRunAt({
          schedule_type: reminder.schedule_type,
          interval_minutes: reminder.interval_minutes,
          fixed_times: reminder.fixed_times,
          timezone: reminder.timezone,
          from_date: nowDate
        });
      }

      const { error: updErr } = await supabase
        .from('reminders')
        .update({
          run_count: newRunCount,
          last_sent_at: nowIso,
          next_run_at: nextRunAt || reminder.next_run_at || nowIso,
          snoozed_until: null,
          status: nextStatus,
          ...syncLegacyFlags(nextStatus)
        })
        .eq('id', reminder.id);

      if (updErr) {
        console.error(`[Scheduler] Failed to update reminder ${reminder.id}:`, updErr.message);
      }
    }

    return stats;
  } catch (err) {
    console.error('[Scheduler] Error in processDueReminders:', err.message);
    return stats;
  }
}

/**
 * Nudge daemon: for `pending` deadlines (user hasn't confirmed tracking yet),
 * sends a nudge every 3 hours reminding the user to decide.
 */
async function processUntrackedDeadlineNudges(options = {}) {
  try {
    const db = options.supabaseClient || supabase;
    const sendFn = options.sendTextMessageFn || sendTextMessage;
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

    const { data: pendingDeadlines, error } = await db
      .from('deadlines')
      .select('*')
      .eq('status', 'pending')
      .lte('updated_at', threeHoursAgo)
      .order('created_at', { ascending: false });

    if (error || !pendingDeadlines || pendingDeadlines.length === 0) return { nudged: 0 };

    // Skip any pending deadline that already has a linked reminder (active, stopped, etc.)
    const pendingIds = pendingDeadlines.map(d => d.id).filter(Boolean);
    const { data: linkedReminders } = await db
      .from('reminders')
      .select('deadline_id')
      .in('deadline_id', pendingIds);

    const trackedDeadlineIds = new Set((linkedReminders || []).map(r => r.deadline_id).filter(Boolean));
    const untrackedDeadlines = pendingDeadlines.filter(d => !trackedDeadlineIds.has(d.id));
    if (untrackedDeadlines.length === 0) return { nudged: 0 };

    const { data: prefRow } = await db
      .from('monitored_chats')
      .select('name')
      .eq('chat_id', 'user_preferences')
      .maybeSingle();

    let userPreferences = { target_chat: null };
    if (prefRow && prefRow.name) {
      try { userPreferences = { ...userPreferences, ...JSON.parse(prefRow.name) }; } catch (e) {}
    }

    const targetChat = userPreferences.target_chat || (OWNER_PHONE.includes('@') ? OWNER_PHONE : `${OWNER_PHONE}@c.us`);
    if (!targetChat) return { nudged: 0 };

    let nudged = 0;
    for (const deadline of untrackedDeadlines) {
      const courseLabel = deadline.course_code ? `[${deadline.course_code}]` : (deadline.title || 'Deadline');
      const deadlineLabel = deadline.deadline_text || 'not specified';
      const quoteExcerpt = deadline.source_quote ? `\n\n"${deadline.source_quote}"` : '';

      const nudgeText =
        `Reminder: You have an untracked deadline for ${courseLabel}.${quoteExcerpt}\n\n` +
        `Deadline: ${deadlineLabel}\n\n` +
        `Would you like me to track this and set reminders for you?\n\n` +
        `Reply "track it" to start reminders, or "dismiss" to ignore.`;

      await sendFn(targetChat, nudgeText);
      console.log(`[NudgeDaemon] Sent nudge for pending deadline ${deadline.id} (${courseLabel})`);
      nudged += 1;

      // Touch updated_at so we don't nudge again for another 3 hours
      await db
        .from('deadlines')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', deadline.id);
    }
    return { nudged };
  } catch (err) {
    console.error('[NudgeDaemon] Error in processUntrackedDeadlineNudges:', err.message);
    return { nudged: 0 };
  }
}

/**
 * Deletes deadlines whose `due_at` has passed (and cascades to linked reminders via ON DELETE CASCADE).
 * Leaves no-date deadlines (`due_at IS NULL`) and standalone reminders (`deadline_id IS NULL`) untouched.
 */
async function cleanupExpiredDeadlines(options = {}) {
  const nowDate = options.now ? new Date(options.now) : new Date();
  const graceMinutes = Number.isFinite(Number(options.graceMinutes)) ? Number(options.graceMinutes) : 0;
  const cutoffIso = new Date(nowDate.getTime() - graceMinutes * 60 * 1000).toISOString();

  try {
    let query = supabase
      .from('deadlines')
      .delete()
      .not('due_at', 'is', null)
      .lt('due_at', cutoffIso)
      .in('status', ['active', 'pending'])
      .select('id, title, due_at');

    if (Array.isArray(options.deadlineIds) && options.deadlineIds.length > 0) {
      query = query.in('id', options.deadlineIds);
    }

    const { data, error } = await query;
    if (error) {
      console.error('[CleanupDaemon] Error deleting expired deadlines:', error.message);
      return { deleted_count: 0, error: error.message };
    }

    const deleted = data || [];
    if (deleted.length > 0) {
      console.log(
        `[CleanupDaemon] Auto-deleted ${deleted.length} expired deadline(s) (and cascaded linked reminders): ${deleted.map(d => d.title).join(', ')}`
      );
    }
    return { deleted_count: deleted.length, deleted };
  } catch (err) {
    console.error('[CleanupDaemon] Unexpected error:', err.message);
    return { deleted_count: 0, error: err.message };
  }
}

/**
 * Initializes and starts the background reminder cron daemon
 */
function initReminderScheduler() {
  console.log('[Scheduler] Initializing background deadline reminder daemon...');

  // Every minute: fire due reminders, then clean up expired deadlines (+ cascaded reminders)
  cron.schedule('* * * * *', async () => {
    await processDueReminders();
    await cleanupExpiredDeadlines();
    try {
      await impromptuService.processEscalations();
    } catch (err) {
      console.error('[Scheduler] impromptuService.processEscalations error:', err.message);
    }
  });

  // Every 15 minutes: nudge user about pending (unconfirmed) deadlines
  cron.schedule('*/15 * * * *', async () => {
    await processUntrackedDeadlineNudges();
  });

  // Keep-alive ping every 8 minutes to prevent Render free-tier from sleeping
  cron.schedule('*/8 * * * *', async () => {
    try {
      const wahaUrl = (process.env.WAHA_API_URL || 'https://twersky-waha.onrender.com').replace(/\/$/, '');
      await axios.get(`${wahaUrl}/ping`, { timeout: 8000 }).catch(() => {});
      const backendUrl = process.env.BACKEND_URL || 'https://twersky-backend.onrender.com';
      await axios.get(`${backendUrl}/health`, { timeout: 8000 }).catch(() => {});
      console.log('[KeepAlive] Sent 8-minute keep-alive ping to WAHA and Backend.');
    } catch (e) {}
  });
}

module.exports = {
  initReminderScheduler,
  processDueReminders,
  cleanupExpiredDeadlines,
  processUntrackedDeadlineNudges,
  calculateEscalatingInterval
};
