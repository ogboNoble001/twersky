const crypto = require('node:crypto');
const supabase = require('../db/client');

const MAX_ROLLING_HISTORY = 30;
const MAX_AUDIT_ENTRIES = 50;

/**
 * Conversation State Subsystem (NOT a tool).
 * Manages public.conversation_state with optimistic concurrency (version column)
 * and Option C reconciliation state.
 */
async function getState(chatId, scopeKey = 'default') {
  if (!chatId) throw new Error('chatId is required for conversationState.getState');

  const { data: existing, error } = await supabase
    .from('conversation_state')
    .select('*')
    .eq('chat_id', chatId)
    .eq('scope_key', scopeKey)
    .maybeSingle();

  if (error) throw new Error(`Failed to fetch conversation_state: ${error.message}`);
  if (existing) return existing;

  const { data: created, error: createErr } = await supabase
    .from('conversation_state')
    .upsert(
      {
        chat_id: chatId,
        scope_key: scopeKey,
        rolling_history: [],
        extracted_facts: [],
        unresolved_items: [],
        message_relationships: [],
        processing_history: [],
        version: 1
      },
      { onConflict: 'chat_id,scope_key' }
    )
    .select()
    .single();

  if (createErr) throw new Error(`Failed to initialize conversation_state: ${createErr.message}`);
  return created;
}

async function updateState(chatId, mutatorFn, scopeKey = 'default', maxRetries = 4) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const current = await getState(chatId, scopeKey);
    const patch = await mutatorFn({
      ...current,
      rolling_history: Array.isArray(current.rolling_history) ? [...current.rolling_history] : [],
      extracted_facts: Array.isArray(current.extracted_facts) ? [...current.extracted_facts] : [],
      unresolved_items: Array.isArray(current.unresolved_items) ? [...current.unresolved_items] : [],
      message_relationships: Array.isArray(current.message_relationships) ? [...current.message_relationships] : [],
      processing_history: Array.isArray(current.processing_history) ? [...current.processing_history] : []
    });

    if (!patch || Object.keys(patch).length === 0) {
      return current;
    }

    const { data: updated, error } = await supabase
      .from('conversation_state')
      .update({
        ...patch,
        version: current.version + 1
      })
      .eq('chat_id', chatId)
      .eq('scope_key', scopeKey)
      .eq('version', current.version)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to update conversation_state: ${error.message}`);
    }
    if (updated) {
      return updated;
    }
  }

  throw new Error(`Optimistic concurrency conflict on conversation_state (${chatId}, ${scopeKey})`);
}

async function appendHistory(chatId, entry, scopeKey = 'default') {
  return updateState(
    chatId,
    state => {
      const history = state.rolling_history;
      const item = {
        message_id: entry.message_id || null,
        sender_id: entry.sender_id || null,
        sender_alt_id: entry.sender_alt_id || null,
        sender_name: entry.sender_name || null,
        is_admin: Boolean(entry.is_admin),
        reply_to_message_id: entry.reply_to_message_id || null,
        body: entry.body || '',
        timestamp: entry.timestamp || Math.floor(Date.now() / 1000)
      };

      const filtered = item.message_id
        ? history.filter(h => h.message_id !== item.message_id)
        : history;
      filtered.push(item);

      const patch = {
        rolling_history: filtered.slice(-MAX_ROLLING_HISTORY)
      };
      if (item.message_id) {
        patch.last_message_id = item.message_id;
      }
      return patch;
    },
    scopeKey
  );
}

async function addUnresolved(chatId, item, scopeKey = 'default') {
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const entry = {
    item_id: item.item_id || crypto.randomUUID(),
    ambiguity_type: item.ambiguity_type || 'ambiguous_date',
    reason: item.reason || 'Requires clarification',
    candidate_deadline_ids: Array.isArray(item.candidate_deadline_ids) ? item.candidate_deadline_ids : [],
    proposed_patch: item.proposed_patch || {},
    raw_text: item.raw_text || '',
    source_message_id: item.source_message_id || null,
    sender_id: item.sender_id || null,
    sender_is_admin: Boolean(item.sender_is_admin),
    status: 'unresolved',
    created_at: item.created_at || now.toISOString(),
    expires_at: item.expires_at || expires.toISOString()
  };

  return updateState(
    chatId,
    state => {
      const items = state.unresolved_items;
      items.push(entry);
      return { unresolved_items: items };
    },
    scopeKey
  );
}

async function resolveUnresolved(chatId, itemId, resolution = {}, scopeKey = 'default') {
  const nowIso = new Date().toISOString();
  return updateState(
    chatId,
    state => {
      const items = state.unresolved_items.map(item => {
        if (item.item_id !== itemId) return item;
        return {
          ...item,
          status: resolution.status || 'resolved',
          resolved_at: nowIso,
          resolved_by_message_id: resolution.resolved_by_message_id || null,
          resolved_deadline_id: resolution.resolved_deadline_id || null,
          resolution_note: resolution.note || null
        };
      });

      const relationships = state.message_relationships;
      if (resolution.resolved_by_message_id && resolution.to_message_id) {
        relationships.push({
          from_message_id: resolution.resolved_by_message_id,
          to_message_id: resolution.to_message_id,
          relation_type: resolution.relation_type || 'clarifies',
          target_item_id: itemId,
          created_at: nowIso
        });
      }

      return {
        unresolved_items: items,
        message_relationships: relationships.slice(-MAX_AUDIT_ENTRIES)
      };
    },
    scopeKey
  );
}

async function recordFact(chatId, fact, scopeKey = 'default') {
  const entry = {
    fact_id: fact.fact_id || crypto.randomUUID(),
    course_code: fact.course_code || null,
    type: fact.type || 'assignment',
    summary: fact.summary || '',
    deadline_id: fact.deadline_id || null,
    source_message_id: fact.source_message_id || null,
    sender_id: fact.sender_id || null,
    confidence: fact.confidence || 'confirmed',
    created_at: fact.created_at || new Date().toISOString()
  };

  return updateState(
    chatId,
    state => {
      const facts = state.extracted_facts;
      facts.push(entry);
      return { extracted_facts: facts.slice(-MAX_AUDIT_ENTRIES) };
    },
    scopeKey
  );
}

async function recordProcessing(chatId, entry, scopeKey = 'default') {
  const nowIso = new Date().toISOString();
  const item = {
    message_id: entry.message_id || null,
    action: entry.action || 'process_message',
    outcome: entry.outcome || 'ignored',
    details: entry.details || null,
    processed_at: entry.processed_at || nowIso
  };

  return updateState(
    chatId,
    state => {
      const history = state.processing_history;
      history.push(item);
      return {
        processing_history: history.slice(-MAX_AUDIT_ENTRIES),
        last_processed_at: nowIso
      };
    },
    scopeKey
  );
}

module.exports = {
  getState,
  updateState,
  appendHistory,
  addUnresolved,
  resolveUnresolved,
  recordFact,
  recordProcessing
};
