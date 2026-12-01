const supabase = require('../db/client');
const { callLLM } = require('./llm');
const conversationState = require('./conversationState');

/**
 * Fetches the last N raw_messages for a chat (including regular members' messages)
 * in chronological order (oldest -> newest).
 */
async function fetchRecentGroupMessages(chatId, limit = 10) {
  if (!chatId) return [];

  const { data, error } = await supabase
    .from('raw_messages')
    .select('id, chat_id, sender_id, sender_alt_id, sender_name, sender_is_admin, reply_to_message_id, body, timestamp, created_at')
    .eq('chat_id', chatId)
    .order('timestamp', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('[ContextRelevance] Failed to fetch raw_messages:', error.message);
    return [];
  }

  return (data || []).reverse();
}

/**
 * Builds the full context window for a group chat:
 * last 10 raw_messages + conversation_state (unresolved_items, extracted_facts, rolling_history).
 */
async function buildContextWindow(chatId, { limit = 10 } = {}) {
  const [recentMessages, state] = await Promise.all([
    fetchRecentGroupMessages(chatId, limit),
    conversationState.getState(chatId)
  ]);

  const unresolvedItems = (state.unresolved_items || []).filter(i => i.status === 'unresolved');

  return {
    chat_id: chatId,
    recent_messages: recentMessages,
    unresolved_items: unresolvedItems,
    extracted_facts: state.extracted_facts || [],
    rolling_history: state.rolling_history || []
  };
}

/**
 * Determines whether a message is academically relevant (deadline, assignment, exam,
 * report, manual, class change, or clarification/correction of a recent/unresolved item)
 * versus casual chatter.
 */
async function checkRelevance(messageText, contextWindow = {}, { callLLMFn = callLLM } = {}) {
  const text = (messageText || '').trim();
  if (!text) {
    return {
      is_relevant: false,
      category: 'chatter',
      reason: 'Empty message',
      references_unresolved_ids: []
    };
  }

  const systemPrompt = `You are a strict relevance classifier for an academic WhatsApp assistant.
Determine if the incoming message is:
1. "deadline": Announces or updates an assignment, exam, test, report, project, lab, manual, or submission.
2. "clarification": Clarifies, confirms, or answers an unresolved academic item or recent group question.
3. "correction": Corrects or reschedules a previously mentioned date, course, or requirement.
4. "class_change": Announces a cancelled, rescheduled, or moved lecture/class.
5. "chatter": Casual conversation, greetings, jokes, unrelated spam.

Output strictly JSON:
{
  "is_relevant": boolean,
  "category": "deadline" | "clarification" | "correction" | "class_change" | "chatter",
  "reason": string,
  "references_unresolved_ids": string[]
}`;

  const recentSummary = (contextWindow.recent_messages || []).map(m => ({
    id: m.id,
    sender: m.sender_name || m.sender_id,
    is_admin: m.sender_is_admin,
    reply_to: m.reply_to_message_id,
    body: m.body
  }));

  const userPrompt = JSON.stringify(
    {
      incoming_message: text,
      recent_messages: recentSummary,
      unresolved_items: contextWindow.unresolved_items || []
    },
    null,
    2
  );

  try {
    const res = await callLLMFn(systemPrompt, userPrompt);
    return {
      is_relevant: Boolean(res?.is_relevant),
      category: res?.category || (res?.is_relevant ? 'deadline' : 'chatter'),
      reason: res?.reason || '',
      references_unresolved_ids: Array.isArray(res?.references_unresolved_ids)
        ? res.references_unresolved_ids
        : []
    };
  } catch (err) {
    console.warn('[ContextRelevance] Relevance check failed, defaulting to relevant:', err.message);
    return {
      is_relevant: true,
      category: 'deadline',
      reason: 'Fallback on classifier error',
      references_unresolved_ids: []
    };
  }
}

module.exports = {
  fetchRecentGroupMessages,
  buildContextWindow,
  checkRelevance
};
