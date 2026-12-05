---
name: reminders
description: Unified configurable reminder system supporting linked deadline reminders, standalone reminders, interval, fixed_times, relative_offset, and one_shot schedules.
---

# Tool 4: `reminders` (Unified Reminders)

Single unified reminder system in `public.reminders` for both deadline-linked reminders (`is_standalone = false`) and standalone reminders (`is_standalone = true`).

## Schedule Types
1. **`interval`**: Fires every `interval_minutes` (default `60`).
2. **`fixed_times`**: Fires at wall-clock `"HH:MM"` times in `timezone` (default `'Africa/Lagos'`), e.g. `["08:00", "20:00"]`.
3. **`relative_offset`**: Linked to a deadline (`deadline_id` + non-negative `relative_offset_minutes` + `deadline.due_at` all required). Fires at `due_at - relative_offset_minutes` and automatically recalculates when the deadline's `due_at` changes.
4. **`one_shot`**: Fires once at `next_run_at`, then transitions to `status = 'completed'`.

## Statuses & Stop Conditions
- **Allowed `status`:** `'active' | 'paused' | 'stopped' | 'completed' | 'expired'` (automatically syncs legacy `is_done` and `is_stopped` booleans).
- **`conditions` (JSONB):** Default `{ "stop_when_done": true }`.
- **`max_runs`:** Optional integer cap; scheduler transitions to `'expired'` when `run_count >= max_runs`.

## Functions

### `create_reminder({ topic, schedule_type, deadline_id, course_code, interval_minutes, fixed_times, relative_offset_minutes, next_run_at, timezone, conditions, max_runs, target_chat_id, source_chat_id })`
Creates an active reminder (`run_count = 0`, `is_standalone = !deadline_id`).
- **Required:** `topic` (string)
- **Optional:**
  - `schedule_type` (default `'interval'`)
  - `deadline_id` (UUID; verifies deadline exists and inherits `course_code` if omitted)
  - `course_code`, `interval_minutes`, `fixed_times` (array of `"HH:MM"`), `relative_offset_minutes`, `next_run_at` (ISO timestamp), `timezone` (default `'Africa/Lagos'`), `conditions` (default `{ stop_when_done: true }`), `max_runs`, `target_chat_id`, `source_chat_id`
- **Validation:**
  - Rejects missing `topic` or invalid `schedule_type`.
  - For `relative_offset`, requires `deadline_id`, non-negative `relative_offset_minutes`, and `deadline.due_at` to be set.
- **Returns:** `{ success: true, reminder }`

### `get_reminder({ id })`
Fetches a reminder by ID.
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, reminder }`

### `update_reminder({ id, topic, schedule_type, interval_minutes, fixed_times, relative_offset_minutes, conditions, max_runs, timezone, next_run_at, target_chat_id })`
Updates reminder configuration and recomputes `next_run_at` when schedule fields change (unless `next_run_at` is explicitly provided).
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, reminder }`

### `reschedule_reminder({ id, next_run_at, relative_offset_minutes, fixed_times, interval_minutes })`
Explicitly sets or recomputes `next_run_at`, clears `snoozed_until`, and sets `status = 'active'`.
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, reminder }`

### `pause_reminder({ id })` / `resume_reminder({ id })`
Transitions reminder between `'paused'` and `'active'`.
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, reminder }`

### `cancel_reminder({ id })` / `complete_reminder({ id })`
Transitions reminder to `'stopped'` (`is_stopped = true`) or `'completed'` (`is_done = true`).
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, reminder }`

### `delete_reminders({ ids, exclude_ids, course_code, status, delete_all })`
Bulk-deletes multiple reminder rows at once (use `delete_all: true` when deleting every reminder, or `exclude_ids` to keep specific ones).
- **Required (at least one):** `ids` (UUID array), `exclude_ids` (UUID array), `course_code`, `status`, or `delete_all: true`
- **Returns:** `{ success: true, deleted_count, deleted }`

### `list_reminders({ deadline_id, is_standalone, status, course_code, limit })`
Lists reminders ordered by `next_run_at ASC NULLS LAST`.
- **Optional:** `deadline_id`, `is_standalone` (boolean), `status` (string or array), `course_code`, `limit` (default `50`)
- **Returns:** `{ success: true, reminders: [...] }`

## Examples
- Linked relative reminder (2 hours before deadline):
  - `reminders({ action: "create_reminder", topic: "Submit GET 201 Report", deadline_id: "<uuid>", schedule_type: "relative_offset", relative_offset_minutes: 120 })`
- Standalone daily fixed-time reminder:
  - `reminders({ action: "create_reminder", topic: "Review CSC 301 notes", course_code: "CSC 301", schedule_type: "fixed_times", fixed_times: ["08:00", "20:00"], timezone: "Africa/Lagos" })`
- One-shot reminder:
  - `reminders({ action: "create_reminder", topic: "Bring lab coat", schedule_type: "one_shot", next_run_at: "2026-12-04T07:30:00+01:00" })`
