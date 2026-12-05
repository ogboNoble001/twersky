const express = require('express');
const router = express.Router();
const supabase = require('../db/client');
const { isAuthorizedUser, normalizeWahaMessage } = require('../utils/helpers');
const { orchestrateUserCommand, orchestrateGroupEvent } = require('../services/agentOrchestrator');
const conversationState = require('../services/conversationState');
const contextRelevance = require('../services/contextRelevance');
const monitoredSources = require('../tools/monitoredSources');
const adminAuthorization = require('../tools/adminAuthorization');
const impromptuService = require('../services/impromptuService');

// In-memory cache to prevent duplicate webhook delivery within 15 seconds
const processedMessageIds = new Set();

/**
 * Deterministic WAHA Webhook Gateway.
 * 1. Normalizes incoming WAHA message (@lid / @c.us / participantAlt / remoteJidAlt).
 * 2. Routes owner DMs directly to the orchestrator.
 * 3. Checks Monitored Sources deterministically.
 * 4. Checks Admin Authorization deterministically (group-specific).
 * 5. ALWAYS saves monitored group messages to raw_messages (with sender_alt_id).
 * 6. Only triggers downstream pipeline for authorized senders (or owner DMs).
 */
async function processIncomingWebhook(bodyData, options = {}) {
  const { event, payload } = bodyData || {};

  if (!event || !payload) {
    return { httpStatus: 400, body: { error: 'Invalid payload' } };
  }

  if (event !== 'message') {
    return { httpStatus: 200, body: { status: 'ignored_event' } };
  }

  const msg = normalizeWahaMessage(payload);

  // Rule 1: Ignore the bot's own outgoing messages
  if (msg.fromMe) {
    return { httpStatus: 200, body: { status: 'ignored_self_message' } };
  }

  // Rule 2: Strict Deduplication Guard
  if (msg.messageId && !options.skipDedup) {
    if (processedMessageIds.has(msg.messageId)) {
      console.log(`[Webhook] Duplicate event for message ${msg.messageId} ignored.`);
      return { httpStatus: 200, body: { status: 'ignored_duplicate' } };
    }
    processedMessageIds.add(msg.messageId);
    const timer = setTimeout(() => processedMessageIds.delete(msg.messageId), 15000);
    if (timer.unref) timer.unref();
  }

  // Rule 3: Drop newsletter channel messages entirely — broadcast-only noise
  if (msg.isNewsletter) {
    return { httpStatus: 200, body: { status: 'ignored_newsletter' } };
  }

  // Rule 4: Owner DM fast-path (check impromptu alert reply first)
  const authorizedUser = process.env.USER_PHONE_NUMBER;
  const senderPhone = (msg.senderId || msg.chatId || '').split('@')[0].replace(/\D/g, '');
  if (msg.isDirectMessage && isAuthorizedUser(payload, authorizedUser)) {
    try {
      const replyResult = await impromptuService.handleWhatsappReply({
        senderPhone: senderPhone || String(authorizedUser || '').replace(/\D/g, ''),
        body: msg.body,
        quotedMessageId: msg.replyToMessageId || null
      });
      const trimmedBody = (msg.body || '').trim();
      const isPureAckOrCancel = /^(ok|okay|ack|got it|noted|thanks|thank you|cancel|stop|dismiss|snooze(?:\s+\d+)?)$/i.test(trimmedBody);
      if (replyResult && replyResult.matched && replyResult.closed_count > 0 && (msg.replyToMessageId || isPureAckOrCancel)) {
        return { httpStatus: 200, body: { status: 'impromptu_reply_handled', ...replyResult } };
      }
    } catch (err) {
      console.error('[Webhook] impromptuService.handleWhatsappReply owner error:', err.message);
    }

    if (options.onOwnerDm) {
      await options.onOwnerDm(payload, msg);
    } else {
      await orchestrateUserCommand(payload);
    }
    return { httpStatus: 200, body: { status: 'orchestrated' } };
  }

  // Rule 4b: Non-owner registered alert_recipients DM
  if (!msg.isGroup && senderPhone) {
    try {
      const { data: recipient } = await supabase
        .from('alert_recipients')
        .select('id, phone_number')
        .eq('phone_number', senderPhone)
        .eq('is_active', true)
        .maybeSingle();

      if (recipient) {
        const replyResult = await impromptuService.handleWhatsappReply({
          senderPhone,
          body: msg.body,
          quotedMessageId: msg.replyToMessageId || null
        });
        return { httpStatus: 200, body: { status: 'impromptu_reply_handled', ...replyResult } };
      }
    } catch (err) {
      console.error('[Webhook] impromptuService.handleWhatsappReply recipient error:', err.message);
    }
  }

  // Rule 5: Deterministic Monitored Sources check
  const monitoredSource = await monitoredSources.get_monitored_source(msg.chatId, {
    allowDm: !msg.isGroup
  });

  if (!monitoredSource) {
    return {
      httpStatus: 200,
      body: { status: msg.isGroup ? 'ignored_unmonitored_group' : 'ignored_unmonitored_dm' }
    };
  }

  console.log(
    `[Webhook] Incoming message from: ${msg.senderId} (alt=${msg.senderAltId || 'none'}, ${msg.senderName || 'unknown'}) in chat: ${msg.chatId}`
  );

  // Rule 6: Deterministic Admin Authorization check (group-specific)
  const authResult = await adminAuthorization.check_authorization({
    chat_id: msg.chatId,
    sender_id: msg.senderId,
    sender_alt_id: msg.senderAltId,
    getGroupParticipantsFn: options.getGroupParticipantsFn
  });
  const isAuthorizedSender = Boolean(authResult.is_authorized);

  // Rule 7: ALWAYS save monitored group messages to raw_messages (regular members included for context)
  const { error: insertError } = await supabase.from('raw_messages').upsert({
    id: msg.messageId,
    chat_id: msg.chatId,
    sender_id: msg.senderId,
    sender_alt_id: msg.senderAltId,
    sender_name: msg.senderName,
    body: msg.body,
    has_media: msg.hasMedia,
    media_url: msg.mediaUrl,
    media_mimetype: msg.mediaMimetype,
    timestamp: msg.timestamp,
    reply_to_message_id: msg.replyToMessageId,
    sender_is_admin: isAuthorizedSender,
    processing_status: isAuthorizedSender ? 'pending' : 'deferred',
    raw_payload: payload
  });

  if (insertError) {
    console.error('[Webhook] Failed to save raw message:', insertError.message);
  } else {
    console.log(
      `[Webhook] Saved raw message ${msg.messageId} from ${msg.senderId} (authorized=${isAuthorizedSender})`
    );
  }

  // Rule 8: Append to rolling_history for context (including regular members)
  try {
    await conversationState.appendHistory(msg.chatId, {
      message_id: msg.messageId,
      sender_id: msg.senderId,
      sender_alt_id: msg.senderAltId,
      sender_name: msg.senderName,
      is_admin: isAuthorizedSender,
      reply_to_message_id: msg.replyToMessageId,
      body: msg.body,
      timestamp: msg.timestamp
    });
  } catch (stateErr) {
    console.warn('[Webhook] Failed to append conversationState history:', stateErr.message);
  }

  // Rule 9: Only trigger downstream pipeline for authorized senders
  if (isAuthorizedSender && msg.body.trim()) {
    if (options.onAuthorizedGroupMessage) {
      await options.onAuthorizedGroupMessage({ msg, monitoredSource, authResult, payload });
    } else if (!options.skipAsyncPipeline) {
      setImmediate(() =>
        runAuthorizedGroupPipeline(
          { msg, monitoredSource, authResult, payload },
          options
        )
      );
    }
  }

  return {
    httpStatus: 200,
    body: {
      status: isAuthorizedSender ? 'saved' : 'saved_context_only',
      authorized: isAuthorizedSender,
      role: authResult.role
    }
  };
}

// WAHA Webhook Receiver
router.post('/whatsapp', async (req, res) => {
  try {
    const result = await processIncomingWebhook(req.body);
    return res.status(result.httpStatus).json(result.body);
  } catch (err) {
    console.error('[Webhook] Error processing event:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.processIncomingWebhook = processIncomingWebhook;
router.runAuthorizedGroupPipeline = runAuthorizedGroupPipeline;

module.exports = router;

/**
 * Authorized Group Pipeline (Phase 4):
 * Builds context window (last 10 raw_messages + conversation_state),
 * runs relevance check, and invokes orchestrateGroupEvent (Option C reconciliation).
 */
async function runAuthorizedGroupPipeline({ msg, monitoredSource, authResult, payload }, options = {}) {
  try {
    const contextWindow = await contextRelevance.buildContextWindow(msg.chatId);
    const relevance = await contextRelevance.checkRelevance(msg.body, contextWindow, {
      callLLMFn: options.callLLMFn
    });

    return await orchestrateGroupEvent(
      { msg, monitoredSource, authResult, contextWindow, relevance, payload },
      {
        callLLMFn: options.callLLMFn,
        sendTextMessageFn: options.sendTextMessageFn
      }
    );
  } catch (err) {
    console.error('[Webhook] Authorized group pipeline error:', err.message);
    return { outcome: 'error', error: err.message };
  }
}
