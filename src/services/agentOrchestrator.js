const { callLLM } = require('./llm');
const { tools } = require('./agentTools');
const { sendTextMessage, getWhatsAppGroups, getChatMessages } = require('./waha');
const { loadToolSkills } = require('./skillLoader');
const conversationState = require('./conversationState');
const contextRelevance = require('./contextRelevance');
const { verifyQuoteInMessage } = require('../utils/helpers');
const supabase = require('../db/client');

/**
 * Resolves a tool call, supporting both `{ name: "deadlines", args: { action: "create", ... } }`
 * and dotted names like `{ name: "monitored_sources.list_monitored", args: { ... } }`.
 */
function resolveToolCall(call = {}) {
  const rawName = String(call.name || '').trim();
  const rawArgs = call.args && typeof call.args === 'object' ? { ...call.args } : {};

  if (rawName.includes('.')) {
    const dotIdx = rawName.indexOf('.');
    const toolName = rawName.slice(0, dotIdx);
    const dottedAction = rawName.slice(dotIdx + 1);
    return {
      toolName,
      args: {
        ...(dottedAction && !rawArgs.action ? { action: dottedAction } : {}),
        ...rawArgs
      }
    };
  }

  return { toolName: rawName, args: rawArgs };
}

/**
 * Builds the dynamic system prompt customized to the owner's preferred name, style,
 * and dynamically loaded tool SKILL.md contracts.
 */
function buildSystemPrompt(
  userName = 'Noble',
  formattingStyle = 'double_newline',
  useName = true,
  skillPromptBlock = ''
) {
  const addressingRule = useName
    ? `1. ADDRESSING YOUR OWNER:
   - Your owner's name is ${userName}.
   - Do NOT overuse or repeatedly insert their name into every response. Use it sparingly and naturally, never awkwardly or robotically.
   - If ${userName} tells you to call them by another name, or asks to change their name or formatting style, use the update_user_preference tool immediately.`
    : `1. ADDRESSING YOUR OWNER:
   - The owner has explicitly requested: DO NOT CALL THEM BY ANY NAME.
   - Never insert ${userName} or any name in your responses. Speak directly, politely, and naturally without addressing them by name.
   - If they later say "Call me [name]", call update_user_preference with user_name and use_name: true.`;

  return `You are Twersky, an intelligent, connected academic personal assistant running on WhatsApp for your owner.

COMMUNICATION & PERSONALITY:
${addressingRule}

2. STYLE & PERSONALITY:
   - Standard natural sentence case (proper capitalization and punctuation).
   - Friendly, conversational, smart, attentive, and direct.
   - No emojis, no markdown bullet lists, no asterisks (**bold**), and no external links.
   - Always state who said what, and explicitly call out missing details as "not stated".

3. GROUP NAMES RULE:
   - ALWAYS refer to groups by their real human-readable title.
   - NEVER show raw technical IDs like @g.us.

4. FORMATTING RULE:
   ${formattingStyle === 'double_newline'
     ? 'You MUST insert an empty blank line gap between EVERY SINGLE SENTENCE (using double newlines \\n\\n).'
     : 'Use standard natural paragraph breaks as requested.'}

5. ARCHITECTURAL INVARIANTS:
   - Flat Deadlines Model: Every deadline, assignment, exam, report, manual, project, or lab is a standalone independent record in deadlines. NO components or parent-child links.
   - Timezone & Date Anchoring (Africa/Lagos, +01:00): Always compute "due_at" and "next_run_at" using Africa/Lagos (+01:00) local calendar dates (e.g., if current local date is Tuesday Dec 1, "Friday" is 2026-12-04T09:00:00+01:00, NEVER 2026-12-05T00:00:00Z). Ensure any date/day stated in prose matches "due_at" in Africa/Lagos.
   - No-Date Academic Items: When an actionable course requirement has no date stated yet (e.g., "GET 210 has no date, just fill and keep it"), STILL call deadlines.create_deadline with due_at: null, date_text: "not stated", status: "pending", and do NOT invent a due date or create a reminder.
   - Flexible Reminder Adjustments: For any natural-language reminder frequency/schedule change (e.g. arbitrary interval_minutes, fixed_times like ["08:00","20:00"], relative_offset_minutes, max_runs, or next_run_at), call reminders with action "update_reminder" or "reschedule_reminder".
   - Honest Execution: Never claim an action succeeded unless the corresponding tool actually ran and succeeded.

6. TOOL SKILL CONTRACTS:
${skillPromptBlock}`;
}

function formatLagosTime(isoString) {
  if (!isoString) return null;
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-US', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
}

async function fetchUserPreferences(fallbackTargetChat = null) {
  const { data: prefRow } = await supabase
    .from('monitored_chats')
    .select('name')
    .eq('chat_id', 'user_preferences')
    .maybeSingle();

  let userPreferences = {
    user_name: 'Noble',
    formatting_style: 'double_newline',
    use_name: true,
    target_chat: fallbackTargetChat,
    filtering_rules: {
      ignore_routine_class_schedules: true,
      custom_rules: []
    }
  };
  if (prefRow && prefRow.name) {
    try {
      const parsed = JSON.parse(prefRow.name);
      userPreferences = {
        ...userPreferences,
        ...parsed,
        filtering_rules: {
          ...userPreferences.filtering_rules,
          ...(parsed.filtering_rules || {})
        }
      };
    } catch (e) {}
  }
  return userPreferences;
}

/**
 * Executes a two-step agent loop for owner DM commands.
 */
async function orchestrateUserCommand(payload, options = {}) {
  const callLLMFn = options.callLLMFn || callLLM;
  const sendTextFn = options.sendTextMessageFn || sendTextMessage;
  const getChatMessagesFn = options.getChatMessagesFn || getChatMessages;
  const getWhatsAppGroupsFn = options.getWhatsAppGroupsFn || getWhatsAppGroups;

  const { from, body } = payload || {};
  const userText = (body || '').trim();

  console.log(`[Orchestrator] Invoking agent for owner DM: "${userText}"`);

  try {
    const toolSkills = loadToolSkills();
    const userPreferences = await fetchUserPreferences(from);

    if (from && userPreferences.target_chat !== from) {
      userPreferences.target_chat = from;
      await supabase
        .from('monitored_chats')
        .update({ name: JSON.stringify(userPreferences) })
        .eq('chat_id', 'user_preferences');
    }

    const userName = userPreferences.user_name || 'Noble';
    const useName = userPreferences.use_name !== false;
    const formattingStyle = userPreferences.formatting_style || 'double_newline';
    const systemPrompt = buildSystemPrompt(userName, formattingStyle, useName, toolSkills.promptBlock);

    const rawTurns = await getChatMessagesFn(from, 8);
    const recentHistory = (rawTurns || [])
      .filter(m => m.body && m.body.trim())
      .map(m => `[${m.fromMe ? 'Twersky' : (useName ? userName : 'User')}]: ${m.body.trim()}`)
      .reverse()
      .slice(-6);

    const quotedText = payload.replyTo?.body || payload._data?.quotedMsg?.body || null;
    const quotedSender = payload.replyTo?.participant || payload._data?.quotedMsg?.author || null;

    const [{ data: contacts }, { data: activeDeadlines }, { data: activeReminders }, { data: monitoredGroups }, { data: timetable }, liveGroups] =
      await Promise.all([
        supabase.from('contacts').select('display_name, role, phone_number').limit(10),
        supabase
          .from('deadlines')
          .select('id, course_code, title, type, details, due_at, date_text, status, created_at')
          .in('status', ['active', 'pending', 'stopped'])
          .order('due_at', { ascending: true, nullsFirst: false }),
        supabase
          .from('reminders')
          .select('id, topic, course_code, deadline_id, schedule_type, next_run_at, status')
          .eq('status', 'active')
          .order('next_run_at', { ascending: true, nullsFirst: false }),
        supabase
          .from('monitored_chats')
          .select('name, chat_id, is_active, auto_track')
          .eq('chat_type', 'group')
          .eq('is_active', true),
        supabase
          .from('timetable_entries')
          .select('course_code, day_of_week, start_time, end_time, venue, is_cancelled_this_week')
          .order('day_of_week', { ascending: true }),
        getWhatsAppGroupsFn()
      ]);

    const mapDeadlineForContext = d => ({
      ...d,
      due_at_lagos: formatLagosTime(d.due_at)
    });
    const mapReminderForContext = r => ({
      ...r,
      next_run_at_lagos: formatLagosTime(r.next_run_at)
    });

    const now = new Date();
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const baselineContext = {
      owner_name: userName,
      user_preferences: userPreferences,
      current_server_time: {
        iso: now.toISOString(),
        day_of_week: days[now.getDay()],
        formatted: now.toLocaleString('en-US', { timeZone: 'Africa/Lagos' })
      },
      recent_conversation_history: recentHistory,
      quoted_message: quotedText ? { sender: quotedSender, text: quotedText } : null,
      live_system_state: {
        open_deadlines_count: (activeDeadlines || []).length,
        active_deadlines_count: (activeDeadlines || []).filter(d => d.status === 'active').length,
        pending_deadlines_count: (activeDeadlines || []).filter(d => d.status === 'pending').length,
        active_deadlines: (activeDeadlines || []).map(mapDeadlineForContext),
        active_reminders: (activeReminders || []).map(mapReminderForContext),
        monitored_groups: (monitoredGroups || []).map(g => ({ chat_id: g.chat_id, name: g.name, auto_track: g.auto_track })),
        timetable: timetable || []
      },
      available_whatsapp_groups: liveGroups || [],
      known_contacts: contacts || []
    };

    const step1Prompt = `System Context:
${JSON.stringify(baselineContext, null, 2)}

User's WhatsApp Message:
"${userText}"

Available Functional Tools (see Tool Skill Contracts in system prompt):
- monitored_sources({ action, ... })
- admin_authorization({ action, ... })
- deadlines({ action, ... })
- reminders({ action, ... }) — use action "update_reminder" or "reschedule_reminder" for any natural-language frequency/schedule adjustment (interval_minutes, fixed_times, relative_offset_minutes, max_runs, next_run_at). Pass `ring_app: true` on `create_reminder` when the owner explicitly asks to ring/call the Twersky Android alarm app for that reminder.

Owner Helper Tools:
- query_context({ group_name, course_code, person_name }): Retrieve recent messages/chat history from a monitored or live WhatsApp group, plus deadlines and timetable. MUST call when the user asks to check, read, or summarize recent/last N messages in a group.
- save_contact({ phone_number, display_name, role, trusted_for_class_changes }): Save or label a contact with a display name, academic role, and optional class-change trust flag (omit phone_number to resolve from the latest raw message).
- delete_contact({ display_name, phone_number }): Delete a stored contact by display_name or phone_number.
- update_user_preference({ user_name, formatting_style, use_name, ignore_routine_class_schedules, add_custom_rule, remove_custom_rule, default_reminder_config }): Update owner preferences, general filtering rules, or global default_reminder_config for auto-tracked deadlines (e.g., { schedule_type: "interval", interval_minutes: 30 } or 270 for 4h30m, { schedule_type: "fixed_times", fixed_times: ["08:00","20:00"] }, or { schedule_type: "relative_offset", relative_offset_minutes: 60 }).
- update_class_status({ course_code, is_cancelled }): Mark a course's class as cancelled or restored in timetable_entries and pause/resume active deadlines for that course_code.

Output strictly JSON:
{
  "thought": "resolve entities and decide tool calls",
  "tool_calls": [
    { "name": "deadlines", "args": { "action": "exact_action_name", "...": "..." } }
  ]
}
RULE: For monitored_sources, admin_authorization, deadlines, and reminders, you MUST ALWAYS include "action": "<action_name>" inside "args" (or use dotted name "tool.action" like "deadlines.delete_deadline"). Never omit "action".`;

    const step1Decision = await callLLMFn(systemPrompt, step1Prompt);
    console.log(
      `[Orchestrator] [Reasoning] (Owner DM) thought=${JSON.stringify(step1Decision?.thought || '')} tool_calls=${JSON.stringify(
        (step1Decision?.tool_calls || []).map(c => ({ name: c.name, args: c.args }))
      )}`
    );
    const executionResults = [];
    if (Array.isArray(step1Decision?.tool_calls)) {
      for (const call of step1Decision.tool_calls) {
        const { toolName, args } = resolveToolCall(call);
        const toolFn = tools[toolName];
        if (!toolFn) {
          executionResults.push({ tool: toolName, args, error: `Unknown tool: ${toolName}` });
          continue;
        }
        try {
          const result = await toolFn(args);
          executionResults.push({ tool: toolName, args, result });
        } catch (e) {
          executionResults.push({ tool: toolName, args, error: e.message });
        }
      }
    }

    // Refresh live_system_state after Step 1 mutations so Step 2 never reads stale pre-tool snapshots
    if (executionResults.length > 0) {
      const [{ data: refreshedDeadlines }, { data: refreshedReminders }] = await Promise.all([
        supabase
          .from('deadlines')
          .select('id, course_code, title, type, details, due_at, date_text, status, created_at')
          .in('status', ['active', 'pending', 'stopped'])
          .order('due_at', { ascending: true, nullsFirst: false }),
        supabase
          .from('reminders')
          .select('id, topic, course_code, deadline_id, schedule_type, next_run_at, status')
          .eq('status', 'active')
          .order('next_run_at', { ascending: true, nullsFirst: false })
      ]);
      if (refreshedDeadlines) {
        baselineContext.live_system_state.open_deadlines_count = refreshedDeadlines.length;
        baselineContext.live_system_state.active_deadlines_count = refreshedDeadlines.filter(d => d.status === 'active').length;
        baselineContext.live_system_state.pending_deadlines_count = refreshedDeadlines.filter(d => d.status === 'pending').length;
        baselineContext.live_system_state.active_deadlines = refreshedDeadlines.map(mapDeadlineForContext);
      }
      if (refreshedReminders) {
        baselineContext.live_system_state.active_reminders = refreshedReminders.map(mapReminderForContext);
      }
    }

    const failedExecutions = executionResults.filter(r => r.error || r.result?.error);
    const executionGuardNote =
      failedExecutions.length > 0
        ? `\nALERT: ${failedExecutions.length} tool call(s) FAILED. You MUST report the exact failure honestly and MUST NOT claim the failed action succeeded.`
        : executionResults.length === 0
          ? `\nNOTE: NO tools were executed in Step 1. Do NOT claim you created, updated, or deleted anything.`
          : '';

    const step2Prompt = `System Context:
${JSON.stringify(baselineContext, null, 2)}

Tool Execution Results:
${JSON.stringify(executionResults, null, 2)}
${executionGuardNote}

User's Original Message:
"${userText}"

CRITICAL RULES:
1. Report only real data from live_system_state and Tool Execution Results. Never fabricate actions, counts, or dates.
2. ALWAYS report deadline and reminder times in Africa/Lagos (+01:00) using "due_at_lagos" and "next_run_at_lagos" (NEVER read raw +00:00 UTC hours as local time).
3. When stating counts, distinguish open_deadlines_count vs active_deadlines_count vs pending_deadlines_count accurately so the number matches the items listed.
4. ${useName ? 'Address the user naturally without overusing their name.' : 'Do NOT use any name.'}
5. Formatting: ${formattingStyle === 'double_newline' ? 'Insert \\n\\n between every sentence.' : 'Natural paragraphs.'}
6. No emojis, no markdown bullets, no asterisks.

Output strictly JSON:
{
  "response": "Your full response"
}`;

    const step2Result = await callLLMFn(systemPrompt, step2Prompt);
    let finalReply = (step2Result?.response || 'Got it.').replace(/\[twersky\]:\s*/gi, '').trim();

    if (formattingStyle === 'double_newline') {
      finalReply = finalReply
        .replace(/([.?!])\s+(?=[A-Z])/g, '$1\n\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    await sendTextFn(from, finalReply);
    return { reply: finalReply, executionResults };
  } catch (err) {
    console.error('[Orchestrator] Owner command execution failed:', err);
    try {
      await sendTextFn(from, 'I ran into a temporary issue while checking that.\n\nPlease ask me again.');
    } catch (sendErr) {
      console.error('[Orchestrator] Failed to send fallback error:', sendErr.message);
    }
    return { error: err.message };
  }
}

/**
 * Orchestrates an authorized group message with Option C reconciliation
 * using conversationState + contextRelevance + dynamically loaded SKILL.md contracts.
 */
async function orchestrateGroupEvent(
  { msg, monitoredSource, authResult, contextWindow, relevance },
  options = {}
) {
  const callLLMFn = options.callLLMFn || callLLM;
  const sendTextFn = options.sendTextMessageFn || sendTextMessage;

  const toolSkills = loadToolSkills();
  const userPreferences = await fetchUserPreferences(null);
  const filteringRules = userPreferences.filtering_rules || {
    ignore_routine_class_schedules: true,
    custom_rules: []
  };
  const effectiveWindow = contextWindow || (await contextRelevance.buildContextWindow(msg.chatId));
  const effectiveRelevance =
    relevance ||
    (await contextRelevance.checkRelevance(msg.body, effectiveWindow, {
      callLLMFn,
      filteringRules
    }));

  if (!effectiveRelevance.is_relevant) {
    await conversationState.recordProcessing(msg.chatId, {
      message_id: msg.messageId,
      action: 'relevance_filter',
      outcome: 'ignored',
      details: effectiveRelevance.reason || 'Casual chatter'
    });
    await supabase
      .from('raw_messages')
      .update({ processing_status: 'ignored', processed_at: new Date().toISOString() })
      .eq('id', msg.messageId);
    return { outcome: 'ignored', executionResults: [] };
  }

  const systemPrompt = buildSystemPrompt(
    userPreferences.user_name || 'Noble',
    userPreferences.formatting_style || 'double_newline',
    userPreferences.use_name !== false,
    toolSkills.promptBlock
  );

  const { data: activeDeadlines } = await supabase
    .from('deadlines')
    .select('id, title, course_code, type, due_at, date_text, status')
    .eq('source_chat_id', msg.chatId)
    .in('status', ['active', 'pending']);

  const now = new Date();
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const groupPrompt = `You are processing an authorized group message with Option C Reconciliation.

Context Window:
${JSON.stringify(
    {
      current_time_iso: now.toISOString(),
      current_time_lagos: now.toLocaleString('en-US', { timeZone: 'Africa/Lagos' }),
      day_of_week_lagos: days[new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Lagos' })).getDay()],
      timezone: 'Africa/Lagos (+01:00)',
      group: { chat_id: msg.chatId, name: monitoredSource?.name, auto_track: monitoredSource?.auto_track },
      incoming_message: {
        message_id: msg.messageId,
        sender_id: msg.senderId,
        sender_name: msg.senderName,
        reply_to_message_id: msg.replyToMessageId,
        body: msg.body,
        authorized_role: authResult?.role
      },
      recent_messages: effectiveWindow.recent_messages,
      unresolved_items: effectiveWindow.unresolved_items,
      existing_group_deadlines: activeDeadlines || []
    },
    null,
    2
  )}

OPTION C RECONCILIATION RULES:
1. Create or update flat standalone records in "deadlines" ONLY for clear, unambiguous facts (complete course code, clear item, and either clear date or explicit "no date").
2. Compute "due_at" using Africa/Lagos (+01:00) local calendar dates anchored to current_time_lagos (e.g., if Tuesday Dec 1, "Friday" is 2026-12-04T09:00:00+01:00, never 2026-12-05T00:00:00Z). Ensure prose in owner_alert matches due_at.
3. When an actionable course requirement explicitly has no date yet (e.g., "GET 210 has no date, just fill and keep it"), call deadlines.create_deadline with due_at: null, date_text: "not stated", status: "pending", and do NOT invent a date or reminder.
4. If a detail is vague/ambiguous (e.g., "next week" without a day, incomplete course code like "GET" without its 3-digit number, or ambiguous target), do NOT create/update a deadline or reminder; put it in "unresolved_to_add".
5. If the incoming message clarifies an entry in "unresolved_items", apply the resolved tool call, list its item_id in "resolved_item_ids", and NEVER invent a date or reminder if none was stated. CRITICAL: unresolved_items[].item_id is ONLY a conversation_state tracking ID and is NOT a deadlines.id. Resolving an unresolved_item for a new announcement MUST call deadlines({ action: "create_deadline", ... }) — NEVER call update_deadline with an item_id. update_deadline may ONLY use an id from existing_group_deadlines or candidate_deadline_ids.
6. Any "source_quote" passed to deadlines must be a verbatim excerpt from incoming_message.body.

Output strictly JSON:
{
  "thought": "analysis",
  "tool_calls": [ { "name": "deadlines" | "reminders", "args": { "action": "...", ... } } ],
  "unresolved_to_add": [ { "ambiguity_type": "ambiguous_date" | "ambiguous_target" | "conflicting_update", "reason": "...", "proposed_patch": {}, "raw_text": "..." } ],
  "resolved_item_ids": [ "uuid" ],
  "facts_to_record": [ { "course_code": "...", "type": "...", "summary": "..." } ],
  "owner_alert": "concise plain-text summary for owner DM or null"
}`;

  const decision = await callLLMFn(systemPrompt, groupPrompt);
  console.log(
    `[Orchestrator] [Reasoning] (Group Event) thought=${JSON.stringify(decision?.thought || '')} tool_calls=${JSON.stringify(
      (decision?.tool_calls || []).map(c => ({ name: c.name, args: c.args }))
    )} unresolved_to_add=${JSON.stringify(decision?.unresolved_to_add || [])} resolved_item_ids=${JSON.stringify(
      decision?.resolved_item_ids || []
    )}`
  );
  const executionResults = [];

  if (Array.isArray(decision?.tool_calls)) {
    for (const call of decision.tool_calls) {
      const { toolName, args } = resolveToolCall(call);
      const toolFn = tools[toolName];
      if (!toolFn) continue;

      if (toolName === 'deadlines' && (args.action === 'create' || args.action === 'create_deadline')) {
        if (args.source_quote && !verifyQuoteInMessage(msg.body, args.source_quote)) {
          executionResults.push({ tool: toolName, error: 'Quote verification failed against message body.' });
          continue;
        }
        args.source_chat_id = args.source_chat_id || msg.chatId;
        args.source_message_id = args.source_message_id || msg.messageId;
        args.source_sender_id = args.source_sender_id || msg.senderId;
        args.sender_name = args.sender_name || msg.senderName;
        args.source_group = args.source_group || monitoredSource?.name;
        if (monitoredSource?.auto_track && args.due_at) {
          args.status = 'active';
        }
      }

      try {
        const result = await toolFn(args);
        executionResults.push({ tool: toolName, args, result });
      } catch (e) {
        executionResults.push({ tool: toolName, error: e.message });
      }
    }
  }

  // Auto-track: deterministically create a linked reminder when auto_track is enabled for the group
  if (monitoredSource?.auto_track && typeof tools.reminders === 'function') {
    const hasExplicitReminder = executionResults.some(
      r => r.tool === 'reminders' && r.result?.success && (r.args?.action === 'create' || r.args?.action === 'create_reminder')
    );
    if (!hasExplicitReminder) {
      const groupCfg =
        monitoredSource.default_reminder_config && Object.keys(monitoredSource.default_reminder_config).length > 0
          ? monitoredSource.default_reminder_config
          : null;
      const globalCfg =
        userPreferences.default_reminder_config && Object.keys(userPreferences.default_reminder_config).length > 0
          ? userPreferences.default_reminder_config
          : null;
      const reminderCfg = groupCfg || globalCfg || {
        schedule_type: 'relative_offset',
        relative_offset_minutes: 60
      };

      for (const r of executionResults) {
        if (
          r.tool === 'deadlines' &&
          (r.args?.action === 'create' || r.args?.action === 'create_deadline') &&
          r.result?.success &&
          r.result?.deadline?.id &&
          r.result?.deadline?.due_at &&
          ['active', 'pending'].includes(r.result?.deadline?.status)
        ) {
          try {
            const remRes = await tools.reminders({
              action: 'create_reminder',
              topic: r.result.deadline.title,
              course_code: r.result.deadline.course_code,
              deadline_id: r.result.deadline.id,
              source_chat_id: msg.chatId,
              ...reminderCfg
            });
            executionResults.push({
              tool: 'reminders',
              args: { action: 'create_reminder', deadline_id: r.result.deadline.id, auto_track: true, ...reminderCfg },
              result: remRes
            });
          } catch (remErr) {
            executionResults.push({ tool: 'reminders', error: remErr.message });
          }
        }
      }
    }
  }

  const failedCalls = executionResults.filter(r => r.error || r.result?.error);
  if (failedCalls.length > 0) {
    console.error('[Orchestrator] Tool call error(s) in group event:', JSON.stringify(failedCalls));
  }

  const unresolvedAdded = [];
  if (Array.isArray(decision?.unresolved_to_add)) {
    for (const u of decision.unresolved_to_add) {
      await conversationState.addUnresolved(msg.chatId, {
        ...u,
        raw_text: u.raw_text || msg.body,
        source_message_id: msg.messageId,
        sender_id: msg.senderId,
        sender_is_admin: Boolean(authResult?.is_authorized)
      });
      unresolvedAdded.push(u);
    }
  }

  const resolvedIds =
    failedCalls.length === 0 && Array.isArray(decision?.resolved_item_ids)
      ? decision.resolved_item_ids
      : [];
  for (const itemId of resolvedIds) {
    const existingItem = (effectiveWindow.unresolved_items || []).find(i => i.item_id === itemId);
    await conversationState.resolveUnresolved(msg.chatId, itemId, {
      resolved_by_message_id: msg.messageId,
      to_message_id: existingItem?.source_message_id || msg.replyToMessageId || null,
      relation_type: 'clarifies'
    });
  }

  if (failedCalls.length === 0 && Array.isArray(decision?.facts_to_record)) {
    for (const f of decision.facts_to_record) {
      await conversationState.recordFact(msg.chatId, {
        ...f,
        source_message_id: msg.messageId,
        sender_id: msg.senderId
      });
    }
  }

  const outcome =
    failedCalls.length > 0
      ? 'error'
      : resolvedIds.length > 0
        ? 'resolved_pending'
        : unresolvedAdded.length > 0 && executionResults.length === 0
          ? 'held_unresolved'
          : 'applied';

  await conversationState.recordProcessing(msg.chatId, {
    message_id: msg.messageId,
    action: 'orchestrate_group_event',
    outcome,
    details: failedCalls.length > 0 ? JSON.stringify(failedCalls) : decision?.thought || null
  });

  await supabase
    .from('raw_messages')
    .update({
      processing_status: outcome === 'held_unresolved' ? 'deferred' : outcome === 'error' ? 'error' : 'processed',
      processed_at: new Date().toISOString()
    })
    .eq('id', msg.messageId);

  if (failedCalls.length === 0 && decision?.owner_alert && (userPreferences.target_chat || options.sendTextMessageFn)) {
    const targetChat = userPreferences.target_chat || process.env.USER_PHONE_NUMBER;
    if (targetChat) {
      await sendTextFn(targetChat, decision.owner_alert);
    }
  }

  return {
    outcome,
    executionResults,
    failedCalls,
    unresolvedAdded,
    resolvedIds
  };
}

module.exports = {
  orchestrateUserCommand,
  orchestrateGroupEvent,
  buildSystemPrompt,
  resolveToolCall,
  formatLagosTime
};
