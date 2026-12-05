---
name: deadlines
description: Flat standalone CRUD and lifecycle management for academic and personal deadlines. No components or parent-child hierarchy.
---

# Tool 3: `deadlines` (Deadlines)

Manages flat, standalone deadline records in `public.deadlines`.

## Core Architectural Invariant
- **Flat Deadlines Only (NO Components Layer):** Every deadline, assignment, exam, test, report, project, lab, or presentation is an independent row in `public.deadlines`. Never nest or link deadlines as parent/child components (e.g., `GET 201 Report` and `GET 201 Assignment` are two separate, independent rows).
- **Allowed `type`:** `'assignment' | 'exam' | 'test' | 'report' | 'project' | 'presentation' | 'lab' | 'other'` (defaults to `'assignment'`).
- **Allowed `status`:** `'active' | 'pending' | 'done' | 'stopped' | 'dismissed' | 'cancelled'` (defaults to `'active'`).
- **Allowed `confidence`:** `'confirmed' | 'tentative' | 'needs_clarification'` (defaults to `'confirmed'`).
- **Legacy Column Sync:** Automatically mirrors `due_at` -> `deadline_timestamp` and `date_text` -> `deadline_text` (or `'not stated'`).

## Functions

### `create_deadline({ title, course_code, type, details, due_at, date_text, status, confidence, source_quote, source_group, source_chat_id, source_message_id, sender_name, source_sender_id, metadata })`
Creates a flat standalone deadline row.
- **Required:** `title` (string)
- **Optional:** `course_code` (uppercased/trimmed), `type`, `details`, `due_at` (valid ISO timestamp or `null`), `date_text`, `status`, `confidence`, `source_quote`, `source_group`, `source_chat_id`, `source_message_id`, `sender_name`, `source_sender_id`, `metadata`
- **Validation:** Rejects missing `title` or unparseable `due_at`.
- **Returns:** `{ success: true, deadline }`

### `get_deadline({ id })`
Fetches a single deadline and its linked `reminders` ordered by `next_run_at ASC`.
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, deadline, reminders: [...] }`

### `update_deadline({ id, title, course_code, type, details, due_at, date_text, status, confidence, metadata })`
Updates mutable fields on a deadline.
- **Required:** `id` (UUID)
- **Validation:** Validates `type`, `status`, `confidence`, and `due_at` if provided.
- **Side Effects:**
  - If `due_at` changed (non-null), automatically calls `reminders.reschedule_for_deadline(id, newIsoDueAt)` to recalculate `next_run_at` for linked `relative_offset` reminders.
  - If `status` changed to `'done'`, `'cancelled'`, `'stopped'`, or `'dismissed'`, cascades to linked reminders (`'done'` completes reminders with `stop_when_done !== false`; `'cancelled' | 'stopped' | 'dismissed'` stops active/paused reminders).
- **Returns:** `{ success: true, deadline, reminder_reschedule, reminder_cascade }`

### `set_deadline_status({ id, status })`
Transitions a deadline's status (`active | pending | done | stopped | dismissed | cancelled`), sets `completed_at` when `'done'`, and cascades to linked reminders.
- **Required:** `id` (UUID), `status`
- **Returns:** `{ success: true, deadline, reminders_updated: number }`

### `delete_deadline({ id })`
Hard-deletes a deadline row (`ON DELETE CASCADE` removes linked reminders).
- **Required:** `id` (UUID)
- **Returns:** `{ success: true, deleted }`

### `delete_deadlines({ ids, exclude_ids, course_code, status, delete_all })`
Bulk-deletes multiple deadline rows at once (use `exclude_ids` when the user says "delete all other deadlines except X", or `delete_all: true` when deleting every deadline).
- **Required (at least one):** `ids` (UUID array), `exclude_ids` (UUID array), `course_code`, `status`, or `delete_all: true` (never call with empty args)
- **Returns:** `{ success: true, deleted_count, deleted }`

### `list_deadlines({ status, course_code, type, source_chat_id, due_before, due_after, limit })`
Lists flat deadlines ordered by `due_at ASC NULLS LAST`.
- **Optional:** `status` (string or array), `course_code` (case-insensitive substring), `type`, `source_chat_id`, `due_before`, `due_after`, `limit` (default `50`)
- **Returns:** `{ success: true, deadlines: [...] }`

### `search_deadlines({ query, status, limit })`
Searches `title`, `course_code`, `details`, and `date_text` case-insensitively. Falls back to `list_deadlines` when `query` is empty.
- **Optional:** `query`, `status`, `limit` (default `20`)
- **Returns:** `{ success: true, deadlines: [...] }`

## Examples
- Create two independent flat deadlines for the same course:
  - `deadlines({ action: "create_deadline", title: "GET 201 Report", course_code: "GET 201", type: "report", due_at: "2026-12-04T17:00:00+01:00", date_text: "Friday 5pm" })`
  - `deadlines({ action: "create_deadline", title: "GET 201 Assignment", course_code: "GET 201", type: "assignment", due_at: "2026-12-07T09:00:00+01:00", date_text: "Monday 9am" })`
- Postpone a deadline (auto-reschedules linked `relative_offset` reminders):
  - `deadlines({ action: "update_deadline", id: "<uuid>", due_at: "2026-12-08T12:00:00+01:00", date_text: "Tuesday 12pm" })`
- Mark done (auto-completes linked reminders with `stop_when_done`):
  - `deadlines({ action: "set_deadline_status", id: "<uuid>", status: "done" })`
- Delete one or multiple deadlines:
  - `deadlines({ action: "delete_deadline", id: "<uuid>" })`
  - `deadlines({ action: "delete_deadlines", exclude_ids: ["<uuid-to-keep>"] })`
  - `deadlines({ action: "delete_deadlines", delete_all: true })`
