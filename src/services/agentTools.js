const supabase = require('../db/client');
const { verifyQuoteInMessage } = require('../utils/helpers');
const { getWhatsAppGroups, getChatMessages } = require('./waha');
const monitoredSources = require('../tools/monitoredSources');
const adminAuthorization = require('../tools/adminAuthorization');
const deadlinesTool = require('../tools/deadlines');
const remindersTool = require('../tools/reminders');

/**
 * Dispatches an action against one of the 4 functional v2 tool modules.
 */
async function dispatchToolAction(moduleObj, actionMap, { action, ...params } = {}) {
  if (!action) {
    return { error: 'action is required.' };
  }
  const fn = actionMap[action] || moduleObj[action];
  if (typeof fn !== 'function') {
    return { error: `Unknown action: ${action}` };
  }
  return fn(params);
}

/**
 * Registry of tools available to the LLM Orchestrator.
 * Exposes the 4 v2 functional tools (monitored_sources, admin_authorization,
 * deadlines, reminders) + owner preference/contact/context helpers.
 */
const tools = {
  // ─── 4 Functional v2 Tools ─────────────────────────────────────────────────
  async monitored_sources(args = {}) {
    return dispatchToolAction(
      monitoredSources,
      {
        list_available_groups: monitoredSources.list_available_groups,
        list_monitored: monitoredSources.list_monitored,
        add_source: monitoredSources.add_source,
        update_source: monitoredSources.update_source,
        remove_source: monitoredSources.remove_source
      },
      args
    );
  },

  async admin_authorization(args = {}) {
    return dispatchToolAction(
      adminAuthorization,
      {
        sync_group_admins: adminAuthorization.sync_group_admins,
        check_authorization: adminAuthorization.check_authorization,
        grant_member: adminAuthorization.grant_member,
        revoke_member: adminAuthorization.revoke_member,
        list_authorized: adminAuthorization.list_authorized
      },
      args
    );
  },

  async deadlines(args = {}) {
    return dispatchToolAction(
      deadlinesTool,
      {
        create: deadlinesTool.create_deadline,
        create_deadline: deadlinesTool.create_deadline,
        get: deadlinesTool.get_deadline,
        get_deadline: deadlinesTool.get_deadline,
        update: deadlinesTool.update_deadline,
        update_deadline: deadlinesTool.update_deadline,
        list: deadlinesTool.list_deadlines,
        list_deadlines: deadlinesTool.list_deadlines,
        search: deadlinesTool.search_deadlines,
        search_deadlines: deadlinesTool.search_deadlines,
        mark_done: p => deadlinesTool.set_deadline_status(p.id, 'done'),
        stop: p => deadlinesTool.set_deadline_status(p.id, 'stopped'),
        dismiss: p => deadlinesTool.set_deadline_status(p.id, 'dismissed'),
        cancel: p => deadlinesTool.set_deadline_status(p.id, 'cancelled'),
        set_status: deadlinesTool.set_deadline_status,
        set_deadline_status: deadlinesTool.set_deadline_status,
        delete: deadlinesTool.delete_deadline,
        delete_deadline: deadlinesTool.delete_deadline,
        delete_many: deadlinesTool.delete_deadlines,
        delete_deadlines: deadlinesTool.delete_deadlines
      },
      args
    );
  },

  async reminders(args = {}) {
    return dispatchToolAction(
      remindersTool,
      {
        create: remindersTool.create_reminder,
        create_reminder: remindersTool.create_reminder,
        get: remindersTool.get_reminder,
        get_reminder: remindersTool.get_reminder,
        update: remindersTool.update_reminder,
        update_reminder: remindersTool.update_reminder,
        reschedule: remindersTool.reschedule_reminder,
        reschedule_reminder: remindersTool.reschedule_reminder,
        pause: remindersTool.pause_reminder,
        pause_reminder: remindersTool.pause_reminder,
        resume: remindersTool.resume_reminder,
        resume_reminder: remindersTool.resume_reminder,
        stop: remindersTool.cancel_reminder,
        cancel: remindersTool.cancel_reminder,
        cancel_reminder: remindersTool.cancel_reminder,
        complete: remindersTool.complete_reminder,
        complete_reminder: remindersTool.complete_reminder,
        delete_many: remindersTool.delete_reminders,
        delete_reminders: remindersTool.delete_reminders,
        list: remindersTool.list_reminders,
        list_reminders: remindersTool.list_reminders
      },
      args
    );
  },

  // ─── Owner Preference, Contact & Context Helpers ───────────────────────────
  async save_contact({ phone_number, display_name, role, trusted_for_class_changes = false }) {
    let cleanPhone = (phone_number || '').replace(/[^0-9]/g, '');

    if (!cleanPhone) {
      const { data: latestMsg } = await supabase
        .from('raw_messages')
        .select('sender_id')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestMsg && latestMsg.sender_id) {
        cleanPhone = latestMsg.sender_id.replace(/[^0-9]/g, '');
      }
    }

    if (!cleanPhone) return { error: 'No phone number provided and no recent messages found.' };

    const { data, error } = await supabase
      .from('contacts')
      .upsert({
        phone_number: cleanPhone,
        display_name: display_name || 'Unknown',
        role: role || 'contact',
        trusted_for_class_changes: Boolean(trusted_for_class_changes)
      })
      .select();

    if (error) return { error: error.message };
    return { success: true, contact: data[0] };
  },

  async delete_contact({ display_name, phone_number }) {
    let query = supabase.from('contacts').delete();

    if (display_name) {
      query = query.ilike('display_name', `%${display_name.trim()}%`);
    } else if (phone_number) {
      const cleanPhone = phone_number.replace(/[^0-9]/g, '');
      query = query.ilike('phone_number', `%${cleanPhone}%`);
    } else {
      return { error: 'Please specify the name or phone number of the contact to delete.' };
    }

    const { data, error } = await query.select();
    if (error) return { error: error.message };
    return { success: true, deleted: data };
  },

  async update_user_preference({ user_name, formatting_style, use_name, filtering_rules, ignore_routine_class_schedules, add_custom_rule, remove_custom_rule, default_reminder_config }) {
    const { data: prefRow } = await supabase
      .from('monitored_chats')
      .select('name')
      .eq('chat_id', 'user_preferences')
      .maybeSingle();

    let current = {
      user_name: 'Noble',
      formatting_style: 'double_newline',
      use_name: true,
      filtering_rules: {
        ignore_routine_class_schedules: true,
        custom_rules: []
      }
    };
    if (prefRow && prefRow.name) {
      try {
        const parsed = JSON.parse(prefRow.name);
        current = {
          ...current,
          ...parsed,
          filtering_rules: {
            ...current.filtering_rules,
            ...(parsed.filtering_rules || {})
          }
        };
      } catch (e) {}
    }

    if (typeof use_name === 'boolean') current.use_name = use_name;
    if (user_name !== undefined) {
      if (user_name === '' || user_name === null) {
        current.use_name = false;
      } else {
        current.user_name = user_name.trim();
        current.use_name = true;
      }
    }
    if (formatting_style) current.formatting_style = formatting_style.trim();
    if (typeof ignore_routine_class_schedules === 'boolean') {
      current.filtering_rules.ignore_routine_class_schedules = ignore_routine_class_schedules;
    }
    if (filtering_rules && typeof filtering_rules === 'object') {
      current.filtering_rules = { ...current.filtering_rules, ...filtering_rules };
    }
    if (add_custom_rule && String(add_custom_rule).trim()) {
      const ruleText = String(add_custom_rule).trim();
      const existing = Array.isArray(current.filtering_rules.custom_rules) ? current.filtering_rules.custom_rules : [];
      if (!existing.includes(ruleText)) {
        current.filtering_rules.custom_rules = [...existing, ruleText];
      }
    }
    if (remove_custom_rule && String(remove_custom_rule).trim()) {
      const target = String(remove_custom_rule).trim().toLowerCase();
      const existing = Array.isArray(current.filtering_rules.custom_rules) ? current.filtering_rules.custom_rules : [];
      current.filtering_rules.custom_rules = existing.filter(r => !r.toLowerCase().includes(target));
    }
    if (default_reminder_config !== undefined) {
      if (default_reminder_config === null) {
        delete current.default_reminder_config;
      } else if (typeof default_reminder_config === 'object') {
        current.default_reminder_config = default_reminder_config;
      }
    }

    let data, error;
    if (prefRow) {
      ({ data, error } = await supabase
        .from('monitored_chats')
        .update({ name: JSON.stringify(current) })
        .eq('chat_id', 'user_preferences')
        .select());
    } else {
      ({ data, error } = await supabase
        .from('monitored_chats')
        .insert({ chat_id: 'user_preferences', name: JSON.stringify(current), chat_type: 'preferences', is_active: false })
        .select());
    }

    const ownerPhone = process.env.USER_PHONE_NUMBER || '2349150573885';
    if (user_name && current.use_name) {
      await supabase.from('contacts').upsert({
        phone_number: ownerPhone,
        display_name: current.user_name,
        role: 'owner',
        trusted_for_class_changes: true
      });
    }

    if (error) return { error: error.message };
    return { success: true, preferences: current };
  },

  async update_class_status({ course_code, is_cancelled }) {
    const code = (course_code || '').toUpperCase();
    const { data, error } = await supabase
      .from('timetable_entries')
      .update({ is_cancelled_this_week: Boolean(is_cancelled) })
      .ilike('course_code', `%${code}%`)
      .select();

    if (is_cancelled) {
      await supabase
        .from('deadlines')
        .update({ status: 'stopped' })
        .eq('status', 'active')
        .ilike('course_code', `%${code}%`);
    } else {
      await supabase
        .from('deadlines')
        .update({ status: 'active' })
        .eq('status', 'stopped')
        .ilike('course_code', `%${code}%`);
    }

    if (error) return { error: error.message };
    return { success: true, updated: data };
  },

  async query_context({ group_name } = {}) {
    const results = {};
    let targetChatId = null;

    if (group_name) {
      const { data: group } = await supabase
        .from('monitored_chats')
        .select('chat_id, name')
        .neq('chat_id', 'user_preferences')
        .ilike('name', `%${group_name.trim()}%`)
        .maybeSingle();

      if (group) {
        targetChatId = group.chat_id;
      } else {
        const liveGroups = await getWhatsAppGroups();
        const matched = liveGroups.find(
          g =>
            g.name.toLowerCase().includes(group_name.toLowerCase()) ||
            group_name.toLowerCase().includes(g.name.toLowerCase())
        );
        if (matched) targetChatId = matched.chat_id;
      }
    } else {
      const { data: firstMonitored } = await supabase
        .from('monitored_chats')
        .select('chat_id, name')
        .eq('is_active', true)
        .eq('chat_type', 'group')
        .limit(1)
        .maybeSingle();
      if (firstMonitored) targetChatId = firstMonitored.chat_id;
    }

    let msgQuery = supabase
      .from('raw_messages')
      .select('body, sender_id, sender_name, timestamp, created_at, chat_id')
      .order('timestamp', { ascending: false })
      .limit(20);

    if (targetChatId) {
      msgQuery = msgQuery.eq('chat_id', targetChatId);
    }

    let { data: messages } = await msgQuery;
    if ((!messages || messages.length === 0) && targetChatId) {
      const liveChatMsgs = await getChatMessages(targetChatId, 15);
      if (liveChatMsgs && liveChatMsgs.length > 0) {
        messages = liveChatMsgs.map(m => ({
          body: m.body,
          sender_id: m.fromMe ? 'Bot' : (m.author || m.from),
          sender_name: m._data?.notifyName || null,
          timestamp: m.timestamp,
          chat_id: targetChatId
        }));
      }
    }

    const { data: allContacts } = await supabase.from('contacts').select('phone_number, display_name, role');
    const contactMap = {};
    if (allContacts) {
      for (const c of allContacts) {
        contactMap[c.phone_number] = `${c.display_name} (${c.role})`;
      }
    }

    results.recent_group_messages = (messages || []).map(m => {
      const cleanSender = (m.sender_id || '').replace(/[^0-9]/g, '');
      const matchedContact = Object.keys(contactMap).find(p => cleanSender.includes(p) || p.includes(cleanSender));
      return {
        body: m.body,
        sender: matchedContact ? contactMap[matchedContact] : (m.sender_name || m.sender_id),
        timestamp: m.timestamp,
        chat_id: m.chat_id
      };
    });

    const { data: allDeadlines } = await supabase
      .from('deadlines')
      .select('*')
      .order('due_at', { ascending: true, nullsFirst: false });
    results.deadlines = allDeadlines || [];

    const { data: timetable } = await supabase.from('timetable_entries').select('*');
    results.timetable = timetable || [];

    return results;
  },

  // ─── Backwards-Compatible Aliases Delegating to src/tools/* ────────────────
  async configure_group({ chat_id, name, linked_to_group_name } = {}) {
    let targetChatId = chat_id;
    let targetName = (name || '').trim();
    const liveGroups = await getWhatsAppGroups();

    if (!targetChatId && targetName && liveGroups.length > 0) {
      const cleanTarget = targetName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const matched = liveGroups.find(g => {
        const cleanG = (g.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return cleanG.includes(cleanTarget) || cleanTarget.includes(cleanG);
      });
      if (matched) {
        targetChatId = matched.chat_id;
        targetName = matched.name;
      }
    }

    if (!targetChatId) {
      return { error: `Could not find a group matching "${targetName || chat_id}".` };
    }

    let linked_chat_id = null;
    if (linked_to_group_name) {
      const { data: parent } = await supabase
        .from('monitored_chats')
        .select('chat_id')
        .neq('chat_id', 'user_preferences')
        .ilike('name', `%${linked_to_group_name}%`)
        .maybeSingle();
      if (parent) linked_chat_id = parent.chat_id;
    }

    return monitoredSources.add_source({ chat_id: targetChatId, name: targetName || 'Group Chat', linked_chat_id });
  },

  async configure_group_auto_track({ chat_id, group_name, auto_track = true } = {}) {
    let targetChatId = chat_id;
    if (!targetChatId && group_name) {
      const { data: matched } = await supabase
        .from('monitored_chats')
        .select('chat_id')
        .neq('chat_id', 'user_preferences')
        .ilike('name', `%${group_name}%`)
        .maybeSingle();
      if (matched) targetChatId = matched.chat_id;
    }
    if (!targetChatId) return { error: 'Please specify which group to configure auto-tracking for.' };
    return monitoredSources.update_source({ chat_id: targetChatId, auto_track: Boolean(auto_track) });
  },

  async save_deadline({
    course_code,
    title,
    details,
    deadline_text,
    target_timestamp,
    source_quote,
    source_group,
    sender_name,
    interval_minutes,
    original_message,
    status = 'active'
  } = {}) {
    if (source_quote && original_message && !verifyQuoteInMessage(original_message, source_quote)) {
      return { error: 'Quote verification failed. The claimed detail was not found verbatim in the message.' };
    }

    const dueAt = target_timestamp && !Number.isNaN(new Date(target_timestamp).getTime())
      ? new Date(target_timestamp).toISOString()
      : null;

    const dlRes = await deadlinesTool.create_deadline({
      title: title || `${course_code || 'Course'} Deadline`,
      course_code,
      details,
      due_at: dueAt,
      date_text: deadline_text,
      status,
      source_quote,
      source_group,
      sender_name
    });

    if (dlRes.error) return dlRes;

    if (status === 'active') {
      await remindersTool.create_reminder({
        topic: dlRes.deadline.title,
        course_code: dlRes.deadline.course_code,
        deadline_id: dlRes.deadline.id,
        schedule_type: 'interval',
        interval_minutes: interval_minutes || 60
      });
    }

    return { success: true, deadline: dlRes.deadline };
  },

  async mark_done({ id, course_code, title } = {}) {
    if (id) return deadlinesTool.set_deadline_status(id, 'done');
    const listRes = await deadlinesTool.list_deadlines({
      status: ['active', 'pending'],
      course_code
    });
    const matches = (listRes.deadlines || []).filter(
      d => !title || (d.title || '').toLowerCase().includes(title.toLowerCase())
    );
    let completed = 0;
    for (const d of matches) {
      const r = await deadlinesTool.set_deadline_status(d.id, 'done');
      if (r.success) completed += 1;
    }
    return { success: true, completed_count: completed };
  },

  async stop_deadline({ id, course_code } = {}) {
    if (id) return deadlinesTool.set_deadline_status(id, 'stopped');
    const listRes = await deadlinesTool.list_deadlines({ status: 'active', course_code });
    let stopped = 0;
    for (const d of listRes.deadlines || []) {
      const r = await deadlinesTool.set_deadline_status(d.id, 'stopped');
      if (r.success) stopped += 1;
    }
    return { success: true, stopped_count: stopped };
  },

  async dismiss_deadline({ id, course_code } = {}) {
    if (id) return deadlinesTool.set_deadline_status(id, 'dismissed');
    const listRes = await deadlinesTool.list_deadlines({ status: 'pending', course_code });
    let dismissed = 0;
    for (const d of listRes.deadlines || []) {
      const r = await deadlinesTool.set_deadline_status(d.id, 'dismissed');
      if (r.success) dismissed += 1;
    }
    return { success: true, dismissed_count: dismissed };
  },

  async remove_deadline({ id, course_code } = {}) {
    if (id) return deadlinesTool.delete_deadline({ id });
    const listRes = await deadlinesTool.list_deadlines({ course_code });
    let removed = 0;
    for (const d of listRes.deadlines || []) {
      const r = await deadlinesTool.delete_deadline({ id: d.id });
      if (r.success) removed += 1;
    }
    return { success: true, removed_count: removed };
  }
};

module.exports = {
  tools,
  toolGroups: {
    monitored_sources: monitoredSources,
    admin_authorization: adminAuthorization,
    deadlines: deadlinesTool,
    reminders: remindersTool
  }
};
