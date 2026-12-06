const supabase = require('../db/client');

const VALID_SCHEDULE_TYPES = new Set(['interval', 'fixed_times', 'relative_offset', 'one_shot']);
const VALID_STATUSES = new Set(['active', 'paused', 'stopped', 'completed', 'expired']);

function syncLegacyFlags(status) {
  switch (status) {
    case 'completed':
      return { is_done: true, is_stopped: false };
    case 'stopped':
    case 'expired':
      return { is_done: false, is_stopped: true };
    case 'paused':
    case 'active':
    default:
      return { is_done: false, is_stopped: false };
  }
}

/**
 * Computes the UTC Date for a wall-clock (year, month, day, hour, minute) in an IANA timezone.
 */
function zonedWallClockToDate(year, month, day, hour, minute, timeZone = 'Africa/Lagos') {
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(approxUtc)).map(p => [p.type, p.value]));
  const tzHour = Number(parts.hour === '24' ? '0' : parts.hour);
  const tzUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    tzHour,
    Number(parts.minute),
    Number(parts.second)
  );
  const offsetMs = tzUtc - approxUtc;
  return new Date(approxUtc - offsetMs);
}

/**
 * Computes the next run timestamp (ISO string) for a reminder configuration.
 */
function computeNextRunAt({
  schedule_type,
  interval_minutes,
  fixed_times,
  relative_offset_minutes,
  deadline_due_at,
  next_run_at,
  timezone = 'Africa/Lagos',
  from_date = new Date()
} = {}) {
  const baseDate = from_date instanceof Date ? from_date : new Date(from_date);

  if (schedule_type === 'relative_offset') {
    if (!deadline_due_at || relative_offset_minutes === null || relative_offset_minutes === undefined) {
      return null;
    }
    const dueMs = new Date(deadline_due_at).getTime();
    if (Number.isNaN(dueMs)) return null;
    return new Date(dueMs - Number(relative_offset_minutes) * 60 * 1000).toISOString();
  }

  if (schedule_type === 'one_shot') {
    if (next_run_at) {
      const d = new Date(next_run_at);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return baseDate.toISOString();
  }

  if (schedule_type === 'fixed_times') {
    const times = Array.isArray(fixed_times) ? fixed_times : [];
    if (times.length === 0) {
      return new Date(baseDate.getTime() + 60 * 60 * 1000).toISOString();
    }

    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = Object.fromEntries(dtf.formatToParts(baseDate).map(p => [p.type, p.value]));
    const y = Number(parts.year);
    const m = Number(parts.month);
    const d = Number(parts.day);

    const candidates = [];
    for (const dayOffset of [0, 1, 2]) {
      const dayRef = new Date(Date.UTC(y, m - 1, d + dayOffset, 12, 0, 0));
      const cy = dayRef.getUTCFullYear();
      const cm = dayRef.getUTCMonth() + 1;
      const cd = dayRef.getUTCDate();

      for (const t of times) {
        const match = String(t).trim().match(/^(\d{1,2}):(\d{2})$/);
        if (!match) continue;
        const hh = Number(match[1]);
        const mm = Number(match[2]);
        if (hh < 0 || hh > 23 || mm < 0 || mm > 59) continue;
        const candidate = zonedWallClockToDate(cy, cm, cd, hh, mm, timezone || 'Africa/Lagos');
        if (candidate.getTime() > baseDate.getTime()) {
          candidates.push(candidate);
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.getTime() - b.getTime());
      return candidates[0].toISOString();
    }
    return new Date(baseDate.getTime() + 24 * 60 * 60 * 1000).toISOString();
  }

  // Default: 'interval'
  const mins = Number(interval_minutes) > 0 ? Number(interval_minutes) : 60;
  return new Date(baseDate.getTime() + mins * 60 * 1000).toISOString();
}

/**
 * Tool 4: Unified Reminders (`reminders`)
 */
async function create_reminder({
  topic,
  schedule_type = 'interval',
  deadline_id = null,
  course_code = null,
  interval_minutes = null,
  fixed_times = null,
  relative_offset_minutes = null,
  next_run_at = null,
  timezone = 'Africa/Lagos',
  conditions = { stop_when_done: true },
  max_runs = null,
  target_chat_id = null,
  source_chat_id = null,
  ring_app = false
} = {}) {
  if (!topic) {
    return { error: 'topic is required.' };
  }
  if (!VALID_SCHEDULE_TYPES.has(schedule_type)) {
    return { error: `Invalid schedule_type: ${schedule_type}` };
  }

  let deadlineDueAt = null;
  if (deadline_id) {
    const { data: dl, error: dlErr } = await supabase
      .from('deadlines')
      .select('id, due_at, deadline_timestamp, course_code')
      .eq('id', deadline_id)
      .maybeSingle();

    if (dlErr) return { error: dlErr.message };
    if (!dl) return { error: `Linked deadline not found: ${deadline_id}` };
    deadlineDueAt = dl.due_at || dl.deadline_timestamp || null;
    if (!course_code && dl.course_code) course_code = dl.course_code;
  }

  if (schedule_type === 'relative_offset') {
    if (!deadline_id) {
      return { error: 'relative_offset schedule_type requires deadline_id.' };
    }
    if (relative_offset_minutes === null || relative_offset_minutes === undefined || Number(relative_offset_minutes) < 0) {
      return { error: 'relative_offset schedule_type requires non-negative relative_offset_minutes.' };
    }
    if (!deadlineDueAt) {
      return { error: 'Linked deadline must have due_at set for relative_offset.' };
    }
  }

  const mergedConditions = {
    ...(conditions && typeof conditions === 'object' ? conditions : { stop_when_done: true }),
    ...(ring_app ? { ring_app: true } : {})
  };

  const computedNextRun =
    next_run_at && schedule_type !== 'relative_offset'
      ? new Date(next_run_at).toISOString()
      : computeNextRunAt({
          schedule_type,
          interval_minutes,
          fixed_times,
          relative_offset_minutes,
          deadline_due_at: deadlineDueAt,
          next_run_at,
          timezone
        });

  const payload = {
    topic: String(topic).trim(),
    course_code: course_code ? String(course_code).toUpperCase().trim() : null,
    deadline_id: deadline_id || null,
    is_standalone: !deadline_id,
    schedule_type,
    interval_minutes: Number(interval_minutes) > 0 ? Number(interval_minutes) : 60,
    fixed_times: fixed_times || null,
    scheduled_times: fixed_times || null,
    relative_offset_minutes: relative_offset_minutes !== null && relative_offset_minutes !== undefined
      ? Number(relative_offset_minutes)
      : null,
    next_run_at: computedNextRun,
    timezone: timezone || 'Africa/Lagos',
    conditions: mergedConditions,
    status: 'active',
    is_done: false,
    is_stopped: false,
    run_count: 0,
    max_runs: max_runs !== null && max_runs !== undefined ? Number(max_runs) : null,
    target_chat_id: target_chat_id || null,
    source_chat_id: source_chat_id || null
  };

  const { data, error } = await supabase
    .from('reminders')
    .insert(payload)
    .select()
    .single();

  if (error) return { error: error.message };
  return { success: true, reminder: data };
}

async function get_reminder({ id } = {}) {
  if (!id) return { error: 'id is required.' };
  const { data, error } = await supabase.from('reminders').select('*').eq('id', id).maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: `Reminder not found: ${id}` };
  return { success: true, reminder: data };
}

async function update_reminder({
  id,
  topic,
  schedule_type,
  interval_minutes,
  fixed_times,
  relative_offset_minutes,
  conditions,
  max_runs,
  timezone,
  next_run_at,
  target_chat_id
} = {}) {
  if (!id) return { error: 'id is required.' };

  const { data: existing, error: fetchErr } = await supabase
    .from('reminders')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) return { error: fetchErr.message };
  if (!existing) return { error: `Reminder not found: ${id}` };

  const nextScheduleType = schedule_type || existing.schedule_type;
  if (!VALID_SCHEDULE_TYPES.has(nextScheduleType)) {
    return { error: `Invalid schedule_type: ${nextScheduleType}` };
  }

  const patch = {};
  if (topic !== undefined) patch.topic = String(topic).trim();
  if (schedule_type !== undefined) patch.schedule_type = schedule_type;
  if (interval_minutes !== undefined) patch.interval_minutes = interval_minutes;
  if (fixed_times !== undefined) {
    patch.fixed_times = fixed_times;
    patch.scheduled_times = fixed_times;
  }
  if (relative_offset_minutes !== undefined) patch.relative_offset_minutes = relative_offset_minutes;
  if (conditions !== undefined) patch.conditions = conditions;
  if (max_runs !== undefined) patch.max_runs = max_runs;
  if (timezone !== undefined) patch.timezone = timezone;
  if (target_chat_id !== undefined) patch.target_chat_id = target_chat_id;

  if (next_run_at !== undefined) {
    patch.next_run_at = next_run_at ? new Date(next_run_at).toISOString() : null;
  } else if (
    schedule_type !== undefined ||
    interval_minutes !== undefined ||
    fixed_times !== undefined ||
    relative_offset_minutes !== undefined ||
    timezone !== undefined
  ) {
    let deadlineDueAt = null;
    if (existing.deadline_id && nextScheduleType === 'relative_offset') {
      const { data: dl } = await supabase
        .from('deadlines')
        .select('due_at, deadline_timestamp')
        .eq('id', existing.deadline_id)
        .maybeSingle();
      deadlineDueAt = dl?.due_at || dl?.deadline_timestamp || null;
    }

    patch.next_run_at = computeNextRunAt({
      schedule_type: nextScheduleType,
      interval_minutes: interval_minutes !== undefined ? interval_minutes : existing.interval_minutes,
      fixed_times: fixed_times !== undefined ? fixed_times : existing.fixed_times,
      relative_offset_minutes:
        relative_offset_minutes !== undefined ? relative_offset_minutes : existing.relative_offset_minutes,
      deadline_due_at: deadlineDueAt,
      timezone: timezone || existing.timezone
    });
  }

  const { data, error } = await supabase
    .from('reminders')
    .update(patch)
    .eq('id', id)
    .select()
    .single();

  if (error) return { error: error.message };
  return { success: true, reminder: data };
}

async function reschedule_reminder({
  id,
  next_run_at,
  relative_offset_minutes,
  fixed_times,
  interval_minutes
} = {}) {
  if (!id) return { error: 'id is required.' };

  const { data: existing, error: fetchErr } = await supabase
    .from('reminders')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) return { error: fetchErr.message };
  if (!existing) return { error: `Reminder not found: ${id}` };

  let deadlineDueAt = null;
  if (existing.deadline_id && existing.schedule_type === 'relative_offset') {
    const { data: dl } = await supabase
      .from('deadlines')
      .select('due_at, deadline_timestamp')
      .eq('id', existing.deadline_id)
      .maybeSingle();
    deadlineDueAt = dl?.due_at || dl?.deadline_timestamp || null;
  }

  const computedNext = next_run_at
    ? new Date(next_run_at).toISOString()
    : computeNextRunAt({
        schedule_type: existing.schedule_type,
        interval_minutes: interval_minutes !== undefined ? interval_minutes : existing.interval_minutes,
        fixed_times: fixed_times !== undefined ? fixed_times : existing.fixed_times,
        relative_offset_minutes:
          relative_offset_minutes !== undefined ? relative_offset_minutes : existing.relative_offset_minutes,
        deadline_due_at: deadlineDueAt,
        timezone: existing.timezone
      });

  const patch = {
    next_run_at: computedNext,
    snoozed_until: null,
    status: 'active',
    ...syncLegacyFlags('active')
  };
  if (relative_offset_minutes !== undefined) patch.relative_offset_minutes = relative_offset_minutes;
  if (fixed_times !== undefined) {
    patch.fixed_times = fixed_times;
    patch.scheduled_times = fixed_times;
  }
  if (interval_minutes !== undefined) patch.interval_minutes = interval_minutes;

  const { data, error } = await supabase
    .from('reminders')
    .update(patch)
    .eq('id', id)
    .select()
    .single();

  if (error) return { error: error.message };
  return { success: true, reminder: data };
}

async function setReminderStatus(id, status) {
  if (!id) return { error: 'id is required.' };
  if (!VALID_STATUSES.has(status)) return { error: `Invalid status: ${status}` };

  const { data, error } = await supabase
    .from('reminders')
    .update({ status, ...syncLegacyFlags(status) })
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) return { error: error.message };
  if (!data) return { error: `Reminder not found: ${id}` };
  return { success: true, reminder: data };
}

async function pause_reminder({ id } = {}) {
  return setReminderStatus(id, 'paused');
}

async function resume_reminder({ id } = {}) {
  return setReminderStatus(id, 'active');
}

async function cancel_reminder({ id } = {}) {
  return setReminderStatus(id, 'stopped');
}

async function complete_reminder({ id } = {}) {
  return setReminderStatus(id, 'completed');
}

async function list_reminders({ deadline_id, is_standalone, status, course_code, limit = 50 } = {}) {
  let query = supabase
    .from('reminders')
    .select('*')
    .order('next_run_at', { ascending: true, nullsFirst: false })
    .limit(limit);

  if (deadline_id) query = query.eq('deadline_id', deadline_id);
  if (typeof is_standalone === 'boolean') query = query.eq('is_standalone', is_standalone);
  if (status) {
    if (Array.isArray(status)) {
      query = query.in('status', status);
    } else {
      query = query.eq('status', status);
    }
  }
  if (course_code) query = query.ilike('course_code', `%${course_code.trim()}%`);

  const { data, error } = await query;
  if (error) return { error: error.message };
  return { success: true, reminders: data || [] };
}

/**
 * Recalculates next_run_at for all active/paused relative_offset reminders linked to a deadline.
 */
async function reschedule_for_deadline(deadline_id, new_due_at) {
  if (!deadline_id || !new_due_at) {
    return { success: true, updated_count: 0, reminders: [] };
  }

  const { data: linked, error } = await supabase
    .from('reminders')
    .select('*')
    .eq('deadline_id', deadline_id)
    .eq('schedule_type', 'relative_offset')
    .in('status', ['active', 'paused']);

  if (error) return { error: error.message };
  if (!linked || linked.length === 0) {
    return { success: true, updated_count: 0, reminders: [] };
  }

  const updated = [];
  for (const r of linked) {
    const nextRun = computeNextRunAt({
      schedule_type: 'relative_offset',
      relative_offset_minutes: r.relative_offset_minutes,
      deadline_due_at: new_due_at,
      timezone: r.timezone
    });

    const { data: row, error: updErr } = await supabase
      .from('reminders')
      .update({ next_run_at: nextRun })
      .eq('id', r.id)
      .select()
      .single();

    if (!updErr && row) updated.push(row);
  }

  return { success: true, updated_count: updated.length, reminders: updated };
}

/**
 * Bulk-deletes multiple reminders at once (e.g., delete_all: true, exclude_ids, ids, course_code, or status).
 * Includes a WHERE clause when delete_all: true so Supabase/PostgREST allows the delete.
 */
async function delete_reminders({ ids, exclude_ids, course_code, status, delete_all = false } = {}) {
  const hasIds = Array.isArray(ids) && ids.length > 0;
  const hasExclude = Array.isArray(exclude_ids) && exclude_ids.length > 0;
  if (!hasIds && !hasExclude && !course_code && !status && !delete_all) {
    return { error: 'Specify ids, exclude_ids, course_code, status, or delete_all: true.' };
  }

  let query = supabase.from('reminders').delete().select('id, topic, course_code, status');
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

module.exports = {
  create_reminder,
  get_reminder,
  update_reminder,
  reschedule_reminder,
  pause_reminder,
  resume_reminder,
  cancel_reminder,
  complete_reminder,
  delete_reminders,
  list_reminders,
  reschedule_for_deadline,
  computeNextRunAt,
  syncLegacyFlags
};
