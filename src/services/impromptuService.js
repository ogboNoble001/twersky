const supabase = require('../db/client');
const { sendTextMessage } = require('./waha');
const fcm = require('./fcm');
const termii = require('./termii');
const { callLLM } = require('./llm');
const { normalizePhone } = require('../utils/helpers');

const IMPROMPTU_WINDOW_MS = 12 * 60 * 60 * 1000; // 12 hours (43,200,000 ms)
const STAGE2_DELAY_MS = 10 * 60 * 1000; // 10 minutes after WhatsApp sent
const STAGE3_DELAY_MS = 5 * 60 * 1000; // 5 minutes after push sent (T+15 min total)

const IMPROMPTU_TYPES = new Set(['test', 'exam']);
const ACTIVE_DEADLINE_STATUSES = new Set(['active', 'pending']);
const OPEN_SESSION_STATUSES = ['whatsapp_wait', 'push_sent_wait_ack', 'push_acked', 'snoozed', 'evaded'];

const ACK_KEYWORDS = new Set([
  'seen',
  'okay',
  'ok',
  'got it',
  "i'm on it",
  'im on it',
  'checking',
  'noted',
  'ack',
  'acknowledged'
]);
const CANCEL_KEYWORDS = new Set(['cancel', 'dismiss', 'stop']);

/**
 * Normalizes a phone number into a WAHA JID if it does not already include '@'.
 * @param {string} phone
 */
function toWahaChatId(phone) {
  if (!phone) return '';
  if (String(phone).includes('@')) return String(phone);
  const digits = normalizePhone(phone);
  return digits ? `${digits}@c.us` : '';
}

/**
 * Sanitizes a field for pipe-delimited compact SMS payloads.
 * @param {unknown} value
 * @param {string} fallback
 */
function sanitizeSmsField(value, fallback) {
  const str = value === undefined || value === null ? '' : String(value).trim();
  if (!str) return fallback;
  return str.replace(/\|/g, '-').replace(/[\r\n]+/g, ' ');
}

/**
 * Checks whether a deadline qualifies for the 12-hour impromptu test/exam alarm window.
 * @param {object} deadline
 * @param {Date|string} [now=new Date()]
 * @returns {boolean}
 */
function isWithinImpromptuWindow(deadline, now = new Date()) {
  if (!deadline || typeof deadline !== 'object') return false;
  if (!IMPROMPTU_TYPES.has(deadline.type)) return false;
  if (!ACTIVE_DEADLINE_STATUSES.has(deadline.status)) return false;
  if (!deadline.due_at) return false;

  const dueMs = new Date(deadline.due_at).getTime();
  const nowMs = new Date(now).getTime();
  if (Number.isNaN(dueMs) || Number.isNaN(nowMs)) return false;

  const diffMs = dueMs - nowMs;
  return diffMs >= 0 && diffMs <= IMPROMPTU_WINDOW_MS;
}

/**
 * Formats a compact pipe-delimited SMS payload truncated to <= 160 characters.
 * Format: TWERSKY|IMP|<sessionId>|<course>|<venue>|<dueEpoch>|<summary>
 * @param {object} session
 * @returns {string}
 */
function formatCompactSms(session = {}) {
  const snapshot = session.payload_snapshot || {};
  const sessionId = sanitizeSmsField(session.id || session.sessionId, 'unknown');
  const course = sanitizeSmsField(snapshot.course_code || session.course_code, 'GEN');
  const venue = sanitizeSmsField(snapshot.venue || session.venue, 'TBA');
  const dueSource = snapshot.due_at || session.due_at;
  const dueMs = dueSource ? new Date(dueSource).getTime() : NaN;
  const dueEpoch = Number.isNaN(dueMs) ? '0' : String(Math.floor(dueMs / 1000));
  const summary = sanitizeSmsField(
    snapshot.title || snapshot.details || session.title,
    'Impromptu test/exam'
  );

  const prefix = `TWERSKY|IMP|${sessionId}|${course}|${venue}|${dueEpoch}|`;
  if (prefix.length >= 160) {
    return prefix.slice(0, 160);
  }

  const maxSummaryLen = 160 - prefix.length;
  if (summary.length <= maxSummaryLen) {
    return `${prefix}${summary}`;
  }

  if (maxSummaryLen <= 3) {
    return `${prefix}${summary.slice(0, maxSummaryLen)}`;
  }
  return `${prefix}${summary.slice(0, maxSummaryLen - 3)}...`;
}

/**
 * Builds the Stage 1 WhatsApp alert message with the mandatory 10-minute warning.
 * @param {object} deadline
 */
function buildStage1WhatsappMessage(deadline) {
  const course = deadline.course_code ? `[${deadline.course_code}] ` : '';
  const typeLabel = (deadline.type || 'test').toUpperCase();
  const dueStr = deadline.due_at ? new Date(deadline.due_at).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' }) : (deadline.date_text || 'Soon');
  const detailsLine = deadline.details ? `\nDetails: ${deadline.details}` : '';
  return (
    `🚨 *IMPROMPTU ${typeLabel} ALERT*\n` +
    `${course}${deadline.title}\n` +
    `Due: ${dueStr}${detailsLine}\n\n` +
    `If you do not reply within 10 minutes, I will send an alarm reminder through the Twersky app.`
  );
}

/**
 * Evaluates a newly created or updated deadline and triggers Stage 1 WhatsApp alerts
 * for subscribed active receivers if it falls within the 12-hour impromptu window.
 * @param {object} params
 * @param {object} params.deadline
 * @param {boolean} [params.isNew=false]
 * @param {boolean} [params.dueAtChanged=false]
 * @param {boolean} [params.detailsChanged=false]
 * @param {object} [options]
 * @returns {Promise<{ triggered: number, sessions: object[] }>}
 */
async function evaluateDeadlineTrigger(
  { deadline, isNew = false, dueAtChanged = false, detailsChanged = false } = {},
  options = {}
) {
  if (!isNew && !dueAtChanged && !detailsChanged) {
    return { triggered: 0, sessions: [] };
  }

  const nowDate = options.now ? new Date(options.now) : new Date();
  const nowIso = nowDate.toISOString();
  const sendFn = options.sendTextMessageFn || sendTextMessage;
  const db = options.supabaseClient || supabase;

  if (!deadline?.id || !isWithinImpromptuWindow(deadline, nowDate)) {
    return { triggered: 0, sessions: [] };
  }

  if (deadline.source_chat_id) {
    const { data: sourceChat } = await db
      .from('monitored_chats')
      .select('metadata')
      .eq('chat_id', deadline.source_chat_id)
      .maybeSingle();

    if (sourceChat?.metadata?.impromptu_enabled === false) {
      return { triggered: 0, sessions: [], suppressedBySource: true };
    }
  }

  const { data: recipients, error: recError } = await db
    .from('alert_recipients')
    .select('*')
    .eq('is_active', true)
    .eq('role', 'receiver');

  if (recError) {
    throw new Error(`Failed to load alert_recipients: ${recError.message}`);
  }

  const matchingRecipients = (recipients || []).filter((r) => {
    const types = Array.isArray(r.subscribed_types) ? r.subscribed_types : ['test', 'exam'];
    return types.includes(deadline.type);
  });

  if (matchingRecipients.length === 0) {
    return { triggered: 0, sessions: [] };
  }

  const { data: existingSessions, error: existErr } = await db
    .from('impromptu_sessions')
    .select('id, recipient_id, status')
    .eq('deadline_id', deadline.id)
    .in('status', OPEN_SESSION_STATUSES);

  if (existErr) {
    throw new Error(`Failed to check existing impromptu_sessions: ${existErr.message}`);
  }

  const activeRecipientIds = new Set((existingSessions || []).map((s) => s.recipient_id));
  const payloadSnapshot = {
    title: deadline.title,
    course_code: deadline.course_code || null,
    type: deadline.type,
    due_at: deadline.due_at,
    date_text: deadline.date_text || null,
    details: deadline.details || null,
    venue: deadline.venue || deadline.metadata?.venue || null
  };

  const createdSessions = [];
  const alertText = buildStage1WhatsappMessage(deadline);

  for (const recipient of matchingRecipients) {
    if (activeRecipientIds.has(recipient.id)) {
      continue;
    }

    const { data: inserted, error: insertErr } = await db
      .from('impromptu_sessions')
      .insert({
        deadline_id: deadline.id,
        recipient_id: recipient.id,
        status: 'whatsapp_wait',
        whatsapp_sent_at: nowIso,
        payload_snapshot: payloadSnapshot
      })
      .select('*')
      .single();

    if (insertErr) {
      throw new Error(`Failed to insert impromptu_session: ${insertErr.message}`);
    }

    let finalSession = inserted;
    const chatId = toWahaChatId(recipient.phone_number);

    if (chatId) {
      try {
        const waResp = await sendFn(chatId, alertText);
        const waMsgId = waResp?.key?.id || waResp?.id || waResp?._data?.key?.id || null;
        if (waMsgId) {
          const { data: updated, error: updErr } = await db
            .from('impromptu_sessions')
            .update({ whatsapp_message_id: waMsgId, whatsapp_sent_at: nowIso })
            .eq('id', inserted.id)
            .select('*')
            .single();
          if (!updErr && updated) {
            finalSession = updated;
          }
        }
      } catch (err) {
        console.error(`[Impromptu] Stage 1 WhatsApp send failed for recipient ${recipient.id}:`, err.message);
      }
    }

    createdSessions.push(finalSession);
  }

  return {
    triggered: createdSessions.length,
    sessions: createdSessions
  };
}

/**
 * Advances Stage 1 -> Stage 2 (FCM Push at T+10m) and Stage 2 -> Stage 3 (SMS Bridge at T+30m).
 * @param {object} [options]
 * @returns {Promise<{ pushes_sent: number, sms_dispatched: number }>}
 */
async function processEscalations(options = {}) {
  const nowDate = options.now ? new Date(options.now) : new Date();
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const sendPushFn = options.sendPushFn || fcm.sendDataPush;
  const sendTermiiSmsFn = options.sendTermiiSmsFn || termii.sendTermiiSms;
  const termiiEnabled = options.termiiConfigured ?? Boolean(process.env.TERMII_API_KEY);
  const db = options.supabaseClient || supabase;

  let pushesSent = 0;
  let smsDispatched = 0;

  const { data: recipients, error: recErr } = await db
    .from('alert_recipients')
    .select('*')
    .eq('is_active', true);

  if (recErr) {
    throw new Error(`Failed to fetch alert_recipients: ${recErr.message}`);
  }

  const recipientById = new Map((recipients || []).map((r) => [r.id, r]));
  const smsBridges = (recipients || []).filter((r) => r.role === 'sms_bridge' && r.fcm_token);

  // Stage 2: whatsapp_wait (>= 10 min) OR snoozed (snooze_until <= now)
  const stage2CutoffIso = new Date(nowMs - STAGE2_DELAY_MS).toISOString();
  const { data: stage2WaitSessions, error: s2Err } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('status', 'whatsapp_wait')
    .lte('whatsapp_sent_at', stage2CutoffIso);

  if (s2Err) {
    throw new Error(`Failed to query Stage 2 whatsapp_wait sessions: ${s2Err.message}`);
  }

  const { data: dueSnoozedSessions, error: snzErr } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('status', 'snoozed')
    .lte('snooze_until', nowIso);

  if (snzErr) {
    throw new Error(`Failed to query due snoozed sessions: ${snzErr.message}`);
  }

  const stage2Candidates = [...(stage2WaitSessions || []), ...(dueSnoozedSessions || [])];

  for (const session of stage2Candidates) {
    const recipient = recipientById.get(session.recipient_id);
    if (recipient?.fcm_token) {
      try {
        await sendPushFn({
          fcmToken: recipient.fcm_token,
          data: {
            type: 'impromptu_alarm',
            session_id: session.id,
            deadline_id: session.deadline_id,
            title: session.payload_snapshot?.title || 'Impromptu Test/Exam',
            course_code: session.payload_snapshot?.course_code || '',
            due_at: session.payload_snapshot?.due_at || '',
            details: session.payload_snapshot?.details || ''
          },
          priority: 'high'
        });
        pushesSent += 1;
      } catch (err) {
        console.error(`[Impromptu] Stage 2 FCM push failed for session ${session.id}:`, err.message);
      }
    }

    const { error: updErr } = await db
      .from('impromptu_sessions')
      .update({
        status: 'push_sent_wait_ack',
        push_sent_at: nowIso
      })
      .eq('id', session.id);

    if (updErr) {
      console.error(`[Impromptu] Failed to update session ${session.id} to push_sent_wait_ack:`, updErr.message);
    }
  }

  // Stage 3: push_sent_wait_ack (>= 5 min after push_sent_at)
  const stage3CutoffIso = new Date(nowMs - STAGE3_DELAY_MS).toISOString();
  const { data: stage3Candidates, error: s3Err } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('status', 'push_sent_wait_ack')
    .lte('push_sent_at', stage3CutoffIso);

  if (s3Err) {
    throw new Error(`Failed to query Stage 3 sessions: ${s3Err.message}`);
  }

  for (const session of stage3Candidates || []) {
    const recipient = recipientById.get(session.recipient_id);
    const compactSms = formatCompactSms(session);
    let smsSucceeded = false;

    if (termiiEnabled && recipient?.phone_number) {
      try {
        const termiiRes = await sendTermiiSmsFn({
          to: recipient.phone_number,
          sms: compactSms
        });
        if (termiiRes?.success) {
          smsSucceeded = true;
        } else if (termiiRes?.error) {
          console.error(`[Impromptu] Stage 3 Termii SMS failed for session ${session.id}:`, termiiRes.error);
        }
      } catch (err) {
        console.error(`[Impromptu] Stage 3 Termii SMS error for session ${session.id}:`, err.message);
      }
    }

    if (!smsSucceeded) {
      for (const bridge of smsBridges) {
        try {
          const pushRes = await sendPushFn({
            fcmToken: bridge.fcm_token,
            data: {
              type: 'impromptu_sms_dispatch',
              session_id: session.id,
              deadline_id: session.deadline_id,
              to_phone: recipient?.phone_number || '',
              sms_body: compactSms
            },
            priority: 'high'
          });
          if (!pushRes?.skipped && !pushRes?.error) {
            smsSucceeded = true;
          }
        } catch (err) {
          console.error(`[Impromptu] Stage 3 SMS bridge push failed for session ${session.id}:`, err.message);
        }
      }
    }

    if (!smsSucceeded) {
      continue;
    }

    const { error: updErr } = await db
      .from('impromptu_sessions')
      .update({
        status: 'sms_sent',
        sms_sent_at: nowIso
      })
      .eq('id', session.id);

    if (updErr) {
      console.error(`[Impromptu] Failed to update session ${session.id} to sms_sent:`, updErr.message);
    } else {
      smsDispatched += 1;
    }
  }

  return {
    pushes_sent: pushesSent,
    sms_dispatched: smsDispatched
  };
}

/**
 * Acknowledges FCM alarm delivery on the receiver device, preventing Stage 3 SMS fallback.
 * @param {string} sessionId
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function ackDelivery(sessionId, options = {}) {
  const db = options.supabaseClient || supabase;
  const nowIso = (options.now ? new Date(options.now) : new Date()).toISOString();

  const { data: existing, error: fetchErr } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('id', sessionId)
    .single();

  if (fetchErr || !existing) {
    throw new Error(`Session not found: ${sessionId}`);
  }

  if (existing.status !== 'push_sent_wait_ack') {
    return existing;
  }

  const { data: updated, error: updErr } = await db
    .from('impromptu_sessions')
    .update({
      status: 'push_acked',
      push_acked_at: nowIso
    })
    .eq('id', sessionId)
    .select('*')
    .single();

  if (updErr) {
    throw new Error(`Failed to ack delivery for session ${sessionId}: ${updErr.message}`);
  }

  return updated;
}

/**
 * Records a user or anti-evasion action on an impromptu session.
 * @param {string} sessionId
 * @param {object} params
 * @param {'seen_explicitly'|'cancelled_by_user'|'snoozed'|'evasion_detected'} params.action
 * @param {number} [params.snooze_minutes]
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function recordAction(sessionId, { action, snooze_minutes } = {}, options = {}) {
  const db = options.supabaseClient || supabase;
  const nowDate = options.now ? new Date(options.now) : new Date();
  const nowIso = nowDate.toISOString();

  const { data: existing, error: fetchErr } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('id', sessionId)
    .single();

  if (fetchErr || !existing) {
    throw new Error(`Session not found: ${sessionId}`);
  }

  let patch;
  if (action === 'seen_explicitly') {
    patch = { status: 'seen_explicitly', resolved_at: nowIso };
  } else if (action === 'cancelled_by_user') {
    patch = { status: 'cancelled_by_user', resolved_at: nowIso };
  } else if (action === 'snoozed') {
    const minutes = Number(snooze_minutes) > 0 ? Number(snooze_minutes) : 5;
    const snoozeUntil = new Date(nowDate.getTime() + minutes * 60000).toISOString();
    patch = { status: 'snoozed', snooze_until: snoozeUntil };
  } else if (action === 'evasion_detected') {
    patch = {
      status: existing.status,
      evasion_count: (existing.evasion_count || 0) + 1
    };
  } else {
    throw new Error(`Unsupported impromptu action: ${action}`);
  }

  const { data: updated, error: updErr } = await db
    .from('impromptu_sessions')
    .update(patch)
    .eq('id', sessionId)
    .select('*')
    .single();

  if (updErr) {
    throw new Error(`Failed to record action '${action}' on session ${sessionId}: ${updErr.message}`);
  }

  return updated;
}

/**
 * Classifies an incoming WhatsApp reply body as explicit ack, explicit cancel, or neither.
 * @param {string} body
 * @returns {'seen_explicitly'|'cancelled_by_user'|null}
 */
async function classifyReplyIntent(body, options = {}) {
  if (!body || typeof body !== 'string') return null;
  const raw = body.trim();
  if (!raw) return null;

  const llmFn = options.llmFn || callLLM;
  try {
    const prompt = [
      'You are classifying a WhatsApp DM reply to an urgent impromptu test/exam alarm.',
      'Return ONLY a JSON object with one key "intent" whose value is one of:',
      '- "seen_explicitly": the user acknowledges the alert, confirms they saw it, or says they are checking/going (e.g. "ok", "saw it", "on my way", "alright thanks heading there").',
      '- "cancelled_by_user": the user says the session is cancelled/postponed/false alarm or wants to cancel the alarm.',
      '- "unrelated": casual greeting, small talk, or unrelated question (e.g. "hi", "how are you?", "what is my schedule?").',
      '',
      `User reply: ${JSON.stringify(raw)}`,
    ].join('\n');

    const responseText = await llmFn(prompt);
    const jsonMatch = String(responseText || '').match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.intent === 'seen_explicitly' || parsed.intent === 'cancelled_by_user') {
        return parsed.intent;
      }
      if (parsed.intent === 'unrelated') {
        return null;
      }
    }
  } catch (err) {
    console.warn('[ImpromptuService] LLM reply classification failed, falling back to keywords:', err.message);
  }

  const cleaned = raw
    .toLowerCase()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ');

  if (!cleaned) return null;
  if (CANCEL_KEYWORDS.has(cleaned)) return 'cancelled_by_user';
  if (ACK_KEYWORDS.has(cleaned)) return 'seen_explicitly';
  return null;
}

/**
 * Handles an incoming WhatsApp DM reply from a registered receiver.
 * Closes open sessions only if the reply is an explicit keyword or quotes the alert message.
 * @param {object} params
 * @param {string} params.senderPhone
 * @param {string} [params.body]
 * @param {string|null} [params.quotedMessageId]
 * @param {object} [options]
 * @returns {Promise<{ matched: boolean, closed_count: number }>}
 */
async function handleWhatsappReply({ senderPhone, body = '', quotedMessageId = null } = {}, options = {}) {
  const db = options.supabaseClient || supabase;
  const nowIso = (options.now ? new Date(options.now) : new Date()).toISOString();
  const normSender = normalizePhone(senderPhone);

  if (!normSender) {
    return { matched: false, closed_count: 0 };
  }

  const { data: recipients, error: recErr } = await db
    .from('alert_recipients')
    .select('id, phone_number')
    .eq('is_active', true);

  if (recErr) {
    throw new Error(`Failed to query alert_recipients: ${recErr.message}`);
  }

  const matchingRecipientIds = (recipients || [])
    .filter((r) => normalizePhone(r.phone_number) === normSender)
    .map((r) => r.id);

  if (matchingRecipientIds.length === 0) {
    return { matched: false, closed_count: 0 };
  }

  const { data: openSessions, error: sessErr } = await db
    .from('impromptu_sessions')
    .select('*')
    .in('recipient_id', matchingRecipientIds)
    .in('status', OPEN_SESSION_STATUSES);

  if (sessErr) {
    throw new Error(`Failed to query open impromptu_sessions: ${sessErr.message}`);
  }

  if (!openSessions || openSessions.length === 0) {
    return { matched: false, closed_count: 0 };
  }

  const keywordIntent = await classifyReplyIntent(body, options);
  const quotedMatches = quotedMessageId
    ? openSessions.filter((s) => s.whatsapp_message_id && s.whatsapp_message_id === quotedMessageId)
    : [];

  let sessionsToClose = [];
  let targetStatus = keywordIntent || 'seen_explicitly';

  if (quotedMatches.length > 0) {
    sessionsToClose = quotedMatches;
  } else if (keywordIntent) {
    sessionsToClose = openSessions;
  } else {
    return { matched: false, closed_count: 0 };
  }

  const idsToClose = sessionsToClose.map((s) => s.id);
  const { data: closed, error: updErr } = await db
    .from('impromptu_sessions')
    .update({
      status: targetStatus,
      resolved_at: nowIso
    })
    .in('id', idsToClose)
    .select('id');

  if (updErr) {
    throw new Error(`Failed to close impromptu_sessions: ${updErr.message}`);
  }

  return {
    matched: true,
    closed_count: closed?.length || 0
  };
}

/**
 * Returns sessions ready for SMS bridge dispatch (push_sent_wait_ack past +20m).
 * @param {object} [options]
 * @returns {Promise<object[]>}
 */
async function getPendingSmsDispatches(options = {}) {
  const db = options.supabaseClient || supabase;
  const nowDate = options.now ? new Date(options.now) : new Date();
  const stage3CutoffIso = new Date(nowDate.getTime() - STAGE3_DELAY_MS).toISOString();

  const { data: sessions, error } = await db
    .from('impromptu_sessions')
    .select('*')
    .eq('status', 'push_sent_wait_ack')
    .lte('push_sent_at', stage3CutoffIso);

  if (error) {
    throw new Error(`Failed to query pending SMS dispatches: ${error.message}`);
  }

  if (!sessions || sessions.length === 0) {
    return [];
  }

  const recipientIds = [...new Set(sessions.map((s) => s.recipient_id))];
  const { data: recipients } = await db
    .from('alert_recipients')
    .select('id, phone_number')
    .in('id', recipientIds);

  const phoneById = new Map((recipients || []).map((r) => [r.id, r.phone_number]));

  return sessions.map((s) => ({
    ...s,
    to_phone: phoneById.get(s.recipient_id) || '',
    sms_body: formatCompactSms(s)
  }));
}

/**
 * Marks a session as having its Stage 3 SMS dispatched.
 * @param {string} sessionId
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function markSmsDispatched(sessionId, options = {}) {
  const db = options.supabaseClient || supabase;
  const nowIso = (options.now ? new Date(options.now) : new Date()).toISOString();

  const { data: updated, error } = await db
    .from('impromptu_sessions')
    .update({
      status: 'sms_sent',
      sms_sent_at: nowIso
    })
    .eq('id', sessionId)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to mark SMS dispatched for session ${sessionId}: ${error.message}`);
  }

  return updated;
}

module.exports = {
  isWithinImpromptuWindow,
  formatCompactSms,
  evaluateDeadlineTrigger,
  processEscalations,
  ackDelivery,
  recordAction,
  handleWhatsappReply,
  getPendingSmsDispatches,
  markSmsDispatched
};
