const supabase = require('../db/client');
const remindersTool = require('./reminders');
const impromptuService = require('../services/impromptuService');

const VALID_TYPES = new Set([
  'assignment',
  'exam',
  'test',
  'report',
  'project',
  'presentation',
  'lab',
  'other'
]);
const VALID_STATUSES = new Set(['active', 'pending', 'done', 'stopped', 'dismissed', 'cancelled']);
const VALID_CONFIDENCE = new Set(['confirmed', 'tentative', 'needs_clarification']);

/**
 * Applies cascading reminder updates when a deadline transitions to a terminal/paused state.
 */
async function cascadeDeadlineStatusToReminders(deadlineId, status) {
  if (!deadlineId) return { updated_count: 0 };

  if (status === 'done') {
    const { data: linked } = await supabase
      .from('reminders')
      .select('id, conditions')
      .eq('deadline_id', deadlineId)
      .in('status', ['active', 'paused']);

    const toComplete = (linked || [])
      .filter(r => r.conditions?.stop_when_done !== false)
      .map(r => r.id);

    if (toComplete.length === 0) return { updated_count: 0 };

    const { data } = await supabase
      .from('reminders')
      .update({ status: 'completed', is_done: true, is_stopped: false })
      .in('id', toComplete)
      .select('id');

    return { updated_count: data?.length || 0 };
  }

  if (status === 'cancelled' || status === 'stopped' || status === 'dismissed') {
    const { data } = await supabase
      .from('reminders')
      .update({ status: 'stopped', is_stopped: true, is_done: false })
      .eq('deadline_id', deadlineId)
      .in('status', ['active', 'paused'])
      .select('id');

    return { updated_count: data?.length || 0 };
  }

  return { updated_count: 0 };
}

/**
 * Tool 3: Deadlines (`deadlines`)
 * Flat standalone records only — NO components or parent-child hierarchy.
 */
async function create_deadline({
  title,
  course_code = null,
  type = 'assignment',
  details = null,
  due_at = null,
  date_text = null,
  status = 'active',
  confidence = 'confirmed',
  source_quote = null,
  source_group = null,
  source_chat_id = null,
  source_message_id = null,
  sender_name = null,
  source_sender_id = null,
  metadata = {}
} = {}) {
  if (!title) {
    return { error: 'title is required.' };
  }
  const normalizedType = VALID_TYPES.has(type) ? type : 'assignment';
  const normalizedStatus = VALID_STATUSES.has(status) ? status : 'active';
  const normalizedConfidence = VALID_CONFIDENCE.has(confidence) ? confidence : 'confirmed';

  const isoDueAt = due_at ? new Date(due_at).toISOString() : null;
  if (due_at && Number.isNaN(new Date(due_at).getTime())) {
    return { error: `Invalid due_at timestamp: ${due_at}` };
  }

  const { data, error } = await supabase
    .from('deadlines')
    .insert({
      title: String(title).trim(),
      course_code: course_code ? String(course_code).toUpperCase().trim() : null,
      type: normalizedType,
      details: details || null,
      due_at: isoDueAt,
      deadline_timestamp: isoDueAt,
      date_text: date_text || null,
      deadline_text: date_text || 'not stated',
      status: normalizedStatus,
      confidence: normalizedConfidence,
      source_quote: source_quote || null,
      source_group: source_group || null,
      source_chat_id: source_chat_id || null,
      source_message_id: source_message_id || null,
      sender_name: sender_name || null,
      source_sender_id: source_sender_id || null,
      completed_at: normalizedStatus === 'done' ? new Date().toISOString() : null,
      metadata: metadata || {}
    })
    .select()
    .single();

  if (error) return { error: error.message };

  try {
    await impromptuService.evaluateDeadlineTrigger({
      deadline: data,
      isNew: true,
      dueAtChanged: Boolean(isoDueAt),
      detailsChanged: Boolean(details)
    });
  } catch (err) {
    console.error('[Deadlines] impromptuService.evaluateDeadlineTrigger error (create):', err.message);
  }

  return { success: true, deadline: data };
}

async function get_deadline({ id } = {}) {
  if (!id) return { error: 'id is required.' };

  const { data: deadline, error } = await supabase
    .from('deadlines')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) return { error: error.message };
  if (!deadline) return { error: `Deadline not found: ${id}` };

  const { data: reminders } = await supabase
    .from('reminders')
    .select('*')
    .eq('deadline_id', id)
    .order('next_run_at', { ascending: true, nullsFirst: false });

  return {
    success: true,
    deadline,
    reminders: reminders || []
  };
}

async function update_deadline({
  id,
  title,
  course_code,
  type,
  details,
  due_at,
  date_text,
  status,
  confidence,
  metadata
} = {}) {
  if (!id) return { error: 'id is required.' };

  const { data: existing, error: fetchErr } = await supabase
    .from('deadlines')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) return { error: fetchErr.message };
  if (!existing) return { error: `Deadline not found: ${id}` };

  const patch = {};
  if (title !== undefined) patch.title = String(title).trim();
  if (course_code !== undefined) {
    patch.course_code = course_code ? String(course_code).toUpperCase().trim() : null;
  }
  if (type !== undefined) {
    if (!VALID_TYPES.has(type)) return { error: `Invalid type: ${type}` };
    patch.type = type;
  }
  const detailsChanged = details !== undefined && details !== existing.details;
  if (details !== undefined) patch.details = details;
  if (date_text !== undefined) {
    patch.date_text = date_text;
    patch.deadline_text = date_text || 'not stated';
  }
  if (confidence !== undefined) {
    if (!VALID_CONFIDENCE.has(confidence)) return { error: `Invalid confidence: ${confidence}` };
    patch.confidence = confidence;
  }
  if (metadata !== undefined) patch.metadata = metadata;

  let dueAtChanged = false;
  let newIsoDueAt = null;
  if (due_at !== undefined) {
    if (due_at === null) {
      patch.due_at = null;
      patch.deadline_timestamp = null;
    } else {
      const parsed = new Date(due_at);
      if (Number.isNaN(parsed.getTime())) {
        return { error: `Invalid due_at timestamp: ${due_at}` };
      }
      newIsoDueAt = parsed.toISOString();
      patch.due_at = newIsoDueAt;
      patch.deadline_timestamp = newIsoDueAt;
      const oldDue = existing.due_at ? new Date(existing.due_at).toISOString() : null;
      dueAtChanged = newIsoDueAt !== oldDue;
    }
  }

  if (status !== undefined) {
    if (!VALID_STATUSES.has(status)) return { error: `Invalid status: ${status}` };
    patch.status = status;
    if (status === 'done') {
      patch.completed_at = new Date().toISOString();
    }
  }

  const { data: updated, error } = await supabase
    .from('deadlines')
    .update(patch)
    .eq('id', id)
    .select()
    .single();

  if (error) return { error: error.message };

  let reminderReschedule = null;
  if (dueAtChanged && newIsoDueAt) {
    reminderReschedule = await remindersTool.reschedule_for_deadline(id, newIsoDueAt);
  }

  let reminderCascade = null;
  if (status !== undefined && status !== existing.status) {
    reminderCascade = await cascadeDeadlineStatusToReminders(id, status);
  }

  try {
    await impromptuService.evaluateDeadlineTrigger({
      deadline: updated,
      isNew: false,
      dueAtChanged,
      detailsChanged
    });
  } catch (err) {
    console.error('[Deadlines] impromptuService.evaluateDeadlineTrigger error (update):', err.message);
  }

  return {
    success: true,
    deadline: updated,
    reminder_reschedule: reminderReschedule,
    reminder_cascade: reminderCascade
  };
}

async function set_deadline_status(idOrObj, statusArg) {
  const id = typeof idOrObj === 'object' ? idOrObj.id : idOrObj;
  const status = typeof idOrObj === 'object' ? idOrObj.status : statusArg;

  if (!id || !status) {
    return { error: 'id and status are required.' };
  }
  if (!VALID_STATUSES.has(status)) {
    return { error: `Invalid status: ${status}` };
  }

  const patch = { status };
  if (status === 'done') {
    patch.completed_at = new Date().toISOString();
  }

  const { data: updated, error } = await supabase
    .from('deadlines')
    .update(patch)
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) return { error: error.message };
  if (!updated) return { error: `Deadline not found: ${id}` };

  const reminderCascade = await cascadeDeadlineStatusToReminders(id, status);

  return {
    success: true,
    deadline: updated,
    reminders_updated: reminderCascade.updated_count
  };
}

async function delete_deadline({ id } = {}) {
  if (!id) return { error: 'id is required.' };

  const { data, error } = await supabase
    .from('deadlines')
    .delete()
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) return { error: error.message };
  if (!data) return { error: `Deadline not found: ${id}` };
  return { success: true, deleted: data };
}

/**
 * Deletes multiple deadlines at once (e.g., delete all except specific IDs, or by status/course_code).
 * At least one of `ids`, `exclude_ids`, `course_code`, `status`, or `delete_all: true` is required.
 */
async function delete_deadlines({ ids, exclude_ids, course_code, status, delete_all = false } = {}) {
  const hasIds = Array.isArray(ids) && ids.length > 0;
  const hasExclude = Array.isArray(exclude_ids) && exclude_ids.length > 0;
  if (!hasIds && !hasExclude && !course_code && !status && !delete_all) {
    return { error: 'Specify ids, exclude_ids, course_code, status, or delete_all: true.' };
  }

  let query = supabase.from('deadlines').delete().select('id, title, course_code, status');
  if (hasIds) {
    query = query.in('id', ids);
  }
  if (hasExclude) {
    const quoted = exclude_ids.map(v => `"${String(v).replace(/"/g, '')}"`).join(',');
    query = query.not('id', 'in', `(${quoted})`);
  }
  if (course_code) {
    query = query.ilike('course_code', `%${String(course_code).trim()}%`);
  }
  if (status) {
    if (Array.isArray(status)) {
      query = query.in('status', status);
    } else {
      query = query.eq('status', status);
    }
  }
  if (!hasIds && !hasExclude && !course_code && !status && delete_all) {
    query = query.not('id', 'is', null);
  }

  const { data, error } = await query;
  if (error) return { error: error.message };
  return { success: true, deleted_count: (data || []).length, deleted: data || [] };
}

async function list_deadlines({
  status,
  course_code,
  type,
  source_chat_id,
  due_before,
  due_after,
  limit = 50
} = {}) {
  let query = supabase
    .from('deadlines')
    .select('*')
    .order('due_at', { ascending: true, nullsFirst: false })
    .limit(limit);

  if (status) {
    if (Array.isArray(status)) {
      query = query.in('status', status);
    } else {
      query = query.eq('status', status);
    }
  }
  if (course_code) query = query.ilike('course_code', `%${course_code.trim()}%`);
  if (type) query = query.eq('type', type);
  if (source_chat_id) query = query.eq('source_chat_id', source_chat_id);
  if (due_before) query = query.lte('due_at', new Date(due_before).toISOString());
  if (due_after) query = query.gte('due_at', new Date(due_after).toISOString());

  const { data, error } = await query;
  if (error) return { error: error.message };
  return { success: true, deadlines: data || [] };
}

async function search_deadlines({ query: searchQuery, status, limit = 20 } = {}) {
  if (!searchQuery || !String(searchQuery).trim()) {
    return list_deadlines({ status, limit });
  }

  const term = String(searchQuery).trim().replace(/[%_(),]/g, '');
  let query = supabase
    .from('deadlines')
    .select('*')
    .or(`title.ilike.%${term}%,course_code.ilike.%${term}%,details.ilike.%${term}%,date_text.ilike.%${term}%`)
    .order('due_at', { ascending: true, nullsFirst: false })
    .limit(limit);

  if (status) {
    if (Array.isArray(status)) {
      query = query.in('status', status);
    } else {
      query = query.eq('status', status);
    }
  }

  const { data, error } = await query;
  if (error) return { error: error.message };
  return { success: true, deadlines: data || [] };
}

module.exports = {
  create_deadline,
  get_deadline,
  update_deadline,
  set_deadline_status,
  delete_deadline,
  delete_deadlines,
  list_deadlines,
  search_deadlines
};
