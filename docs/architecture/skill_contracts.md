# Twersky Phase 1 — Tool & Subsystem Contracts (`SKILL.md` Spec)

> **Architectural Invariants**
> 1. **Flat Deadlines Model (NO Components Layer):** Every deadline, assignment, exam, report, project, lab, or presentation is a standalone independent row in `public.deadlines`. For example, `GET 201 Report` and `GET 201 Assignment` are separate, unconnected records.
> 2. **Exactly 4 Functional Tools:**
>    1. `monitored_sources` (Monitored Sources)
>    2. `admin_authorization` (Admin Authorization)
>    3. `deadlines` (Deadlines)
>    4. `reminders` (Unified Reminders)
> 3. **Conversation State is a Subsystem (NOT a 5th Tool):** Managed internally by the webhook ingestion pipeline and orchestrator (`conversation_state` + `raw_messages`). The LLM never calls a "conversation state tool."
> 4. **WhatsApp Identity & LID Compatibility:** All sender matching must check both `sender_id` (`@c.us` or `@lid`) and `sender_alt_id` (`_data.key.participantAlt` / `_data.key.remoteJidAlt`).

---

## Tool 1: `monitored_sources` (Monitored Sources)

Manages which WhatsApp groups/chats Twersky listens to and stores messages from, plus group-level defaults.

### Backing Table
- `public.monitored_chats` (`chat_id`, `name`, `chat_type`, `is_active`, `auto_track`, `admin_auth_mode`, `default_reminder_config`, `linked_chat_id`, `last_synced_at`, `metadata`)
- Note: The existing sentinel row `chat_id = 'user_preferences'` (`chat_type = 'preferences'`, `is_active = FALSE`) is preserved and excluded from monitored group listings.

### Actions & Contracts

| Action | Required Inputs | Optional Inputs | Behavior & Return |
|---|---|---|---|
| `list_available_groups` | — | — | Calls WAHA `getWhatsAppGroups()` and merges with `monitored_chats` (`chat_type = 'group'`) to show `chat_id`, `name`, `member_count`, `is_monitored`, `is_active`, `auto_track`. |
| `list_monitored` | — | `active_only` (bool, default `true`) | Queries `monitored_chats` where `chat_type = 'group'` (excluding `user_preferences`). |
| `add_source` | `chat_id`, `name` | `auto_track` (bool, default `false`), `admin_auth_mode` (default `'group_admins_default'`), `default_reminder_config` (object), `linked_chat_id` (text) | Upserts `monitored_chats` with `is_active = true`, `chat_type = 'group'`. Triggers initial `admin_authorization.sync_group_admins` for `chat_id`. |
| `update_source` | `chat_id` | `name`, `is_active`, `auto_track`, `admin_auth_mode`, `default_reminder_config`, `linked_chat_id` | Updates specified fields on `monitored_chats` where `chat_type <> 'preferences'`. |
| `remove_source` | `chat_id` | — | Soft-disables (`is_active = false`) so historical `raw_messages`, `deadlines`, and `group_authorizations` remain intact. |

---

## Tool 2: `admin_authorization` (Admin Authorization)

Controls who is authorized to create or modify deadlines/reminders from group messages.

### Core Rules
1. **Group-Specific:** Authorization is scoped strictly to `(chat_id, sender_id)`. Being an admin in Group A grants **zero** authority in Group B.
2. **WhatsApp Group Admins Authorized by Default:** When `monitored_chats.admin_auth_mode = 'group_admins_default'`, any participant with WAHA `admin` / `superadmin` role in that group is authorized (`is_authorized = true`, `can_create_deadlines = true`, `can_update_deadlines = true`, `can_configure_reminders = true`).
3. **Explicit Overrides:** The owner can promote a regular member (`grant_member`, e.g., a class rep who isn't a WhatsApp admin) or revoke an admin (`revoke_member`). Explicit overrides (`source = 'manual_override'`) are **not** overwritten by subsequent `sync_group_admins` runs.
4. **Regular Members' Messages Still Saved for Context:** Even when `is_authorized = false`, `webhook.js` **always** persists the message to `raw_messages` and appends it to `conversation_state.rolling_history`. Unverified claims from non-authorized members are held in `conversation_state.unresolved_items` (Option C) rather than mutating `deadlines` directly.

### Backing Table
- `public.group_authorizations`

### Actions & Contracts

| Action | Required Inputs | Optional Inputs | Behavior & Return |
|---|---|---|---|
| `sync_group_admins` | `chat_id` | — | Fetches group participants from WAHA (`/api/{session}/groups/{chatId}`). Upserts `group_admin` / `superadmin` rows with `source = 'whatsapp_sync'` and `is_authorized = true`, skipping any row where `source = 'manual_override'`. Updates `monitored_chats.last_synced_at`. |
| `check_authorization` | `chat_id`, `sender_id` | `sender_alt_id` | Checks `group_authorizations` matching `chat_id` AND (`sender_id` OR `sender_alt_id`). If no row exists and `admin_auth_mode = 'group_admins_default'`, performs on-demand WAHA participant check. Returns `{ is_authorized, role, source, permissions }`. |
| `grant_member` | `chat_id`, `sender_id` | `sender_alt_id`, `sender_name`, `notes` | Upserts row with `role = 'authorized_member'`, `source = 'manual_override'`, `is_authorized = true`, all `can_* = true`. |
| `revoke_member` | `chat_id`, `sender_id` | `notes` | Upserts row with `role = 'revoked'`, `source = 'manual_override'`, `is_authorized = false`, all `can_* = false`. |
| `list_authorized` | `chat_id` | `include_revoked` (bool, default `false`) | Lists authorization records for `chat_id`. |

---

## Tool 3: `deadlines` (Deadlines)

Single flat CRUD + lifecycle tool for all academic/personal deadlines. **No components, no subtasks, no parent-child links.**

### Backing Table
- `public.deadlines`

### Canonical Record Shape
```json
{
  "id": "uuid",
  "title": "GET 206 Lab Report",
  "course_code": "GET 206",
  "type": "report",
  "details": "Submit printed copy to lab office",
  "due_at": "2026-12-04T17:00:00+01:00",
  "date_text": "Friday 5pm",
  "status": "active",
  "confidence": "confirmed",
  "source_quote": "GET 206 report is due Friday 5pm",
  "source_group": "300LVL Computer Engineering",
  "source_chat_id": "120363...@g.us",
  "source_message_id": "true_120363...",
  "sender_name": "Wisdom",
  "source_sender_id": "234...@c.us"
}
```
- Allowed `type`: `'assignment' | 'exam' | 'test' | 'report' | 'project' | 'presentation' | 'lab' | 'other'`
- Allowed `status`: `'active' | 'pending' | 'done' | 'stopped' | 'dismissed' | 'cancelled'`
- Allowed `confidence`: `'confirmed' | 'tentative' | 'needs_clarification'`

### Actions & Contracts

| Action | Required Inputs | Optional Inputs | Behavior & Return |
|---|---|---|---|
| `create` | `title` | `course_code`, `type` (default `'assignment'`), `details`, `due_at`, `date_text`, `status` (default `'active'`), `confidence` (default `'confirmed'`), `source_quote`, `source_group`, `source_chat_id`, `source_message_id`, `sender_name`, `source_sender_id`, `metadata` | Inserts flat row into `deadlines` (syncing `deadline_timestamp = due_at` and `deadline_text = date_text` for backwards compatibility). If `monitored_chats.default_reminder_config` is set and `status = 'active'`, optionally delegates default reminder creation to `reminders`. |
| `update` | `id` | Any mutable field (`title`, `course_code`, `type`, `details`, `due_at`, `date_text`, `status`, `confidence`, `metadata`) | Updates `deadlines` row. **Side effect:** If `due_at` changed, automatically triggers `reminders.reschedule_for_deadline(id, new_due_at)` so relative-offset reminders recalculate `next_run_at`. |
| `list` | — | `status` (array/string), `course_code`, `type`, `source_chat_id`, `due_before`, `due_after`, `limit` | Returns matching flat deadline records ordered by `due_at ASC NULLS LAST`. |
| `get` | `id` | — | Returns single deadline + its linked `reminders` summary. |
| `mark_done` | `id` | — | Sets `status = 'done'`, `completed_at = NOW()`. **Side effect:** Marks all linked `reminders` where `conditions.stop_when_done = true` as `status = 'completed'`, `is_done = true`. |
| `stop` | `id` | — | Sets `status = 'stopped'`. **Side effect:** Pauses/stops linked active reminders. |
| `dismiss` | `id` | — | Sets `status = 'dismissed'`. Stops linked reminders. |
| `cancel` | `id` | — | Sets `status = 'cancelled'`. Stops linked reminders. |
| `delete` | `id` | — | Hard-deletes row (`ON DELETE CASCADE` removes linked reminders). |

---

## Tool 4: `reminders` (Unified Reminders)

Single configurable reminder system supporting linked deadline reminders, standalone reminders, intervals, fixed times, relative offsets, and stop conditions.

### Backing Table
- `public.reminders`

### Schedule Types
1. **`interval`**: Fires every `interval_minutes` (e.g., `60`, `720`).
2. **`fixed_times`**: Fires at specific wall-clock times in `timezone` (e.g., `fixed_times: ["08:00", "20:00"]`).
3. **`relative_offset`**: Linked to a deadline (`deadline_id` required, `deadlines.due_at` required). Fires at `due_at - (relative_offset_minutes * interval '1 minute')` (e.g., `1440` = 1 day before due date, `120` = 2 hours before). Automatically recalculates `next_run_at` whenever the linked deadline's `due_at` is updated.
4. **`one_shot`**: Fires once at `next_run_at`, then transitions to `status = 'completed'`.

### Stop Conditions (`conditions` JSONB)
```json
{
  "stop_when_done": true,
  "stop_after_due": true,
  "quiet_hours_enabled": true
}
```
- `max_runs` (integer column) + `run_count` (integer column): When `max_runs IS NOT NULL AND run_count >= max_runs`, scheduler transitions reminder to `status = 'expired'`.
- Quiet hours (`quiet_hours_start` / `quiet_hours_end`, default `23:00`–`06:00` in `timezone`): If `quiet_hours_enabled = true` and `next_run_at` falls in quiet hours, scheduler defers `next_run_at` to `quiet_hours_end`.

### Actions & Contracts

| Action | Required Inputs | Optional Inputs | Behavior & Return |
|---|---|---|---|
| `create` | `topic`, `schedule_type` | `deadline_id`, `course_code`, `interval_minutes`, `fixed_times`, `relative_offset_minutes`, `next_run_at`, `timezone`, `quiet_hours_start`, `quiet_hours_end`, `conditions`, `max_runs`, `target_chat_id`, `source_chat_id` | Validates schedule parameters (`relative_offset` requires `deadline_id` + `relative_offset_minutes` and computes `next_run_at = deadline.due_at - offset`). Sets `is_standalone = (deadline_id IS NULL)`. Inserts into `reminders` with `status = 'active'`. |
| `update` | `id` | `topic`, `schedule_type`, `interval_minutes`, `fixed_times`, `relative_offset_minutes`, `conditions`, `max_runs`, `quiet_hours_start`, `quiet_hours_end`, `timezone` | Updates config and recomputes `next_run_at`. |
| `reschedule` | `id` | `next_run_at`, `relative_offset_minutes`, `fixed_times`, `interval_minutes` | Explicitly sets or recalculates `next_run_at`, clears `snoozed_until`, sets `status = 'active'`. |
| `snooze` | `id`, `snooze_minutes` | — | Sets `snoozed_until = NOW() + snooze_minutes`, `next_run_at = GREATEST(next_run_at, snoozed_until)`. |
| `pause` / `resume` | `id` | — | Toggles `status` between `'paused'` and `'active'`. |
| `stop` / `complete` | `id` | — | Sets `status = 'stopped'` (`is_stopped = true`) or `'completed'` (`is_done = true`). |
| `list` | — | `deadline_id`, `is_standalone`, `status`, `course_code` | Lists matching reminders ordered by `next_run_at ASC`. |
| `delete` | `id` | — | Hard-deletes reminder row. |

---

## Subsystem (Internal): Conversation State

> **Not a tool.** Invoked automatically by `webhook.js` and `agentOrchestrator.js` before/after tool calls.

### Backing Table
- `public.conversation_state` (unique per `(chat_id, scope_key)`) + `public.raw_messages`

### State Components
1. **`rolling_history` (JSONB array, bounded to last 30 messages):**
   - Appended for **every** message in an active `monitored_chats` group — **including regular (non-admin) members**.
   - Entry shape: `{ message_id, sender_id, sender_alt_id, sender_name, is_admin, reply_to_message_id, body, timestamp }`.
2. **`extracted_facts` (JSONB array):**
   - Confirmed facts already persisted to `deadlines` or `reminders`: `{ fact_id, course_code, type, summary, deadline_id, source_message_id, sender_id, confidence, created_at }`.
3. **`unresolved_items` (JSONB array — Option C Reconciliation):**
   - Holds ambiguous, partial, conflicting, or non-admin-originated claims without mutating `deadlines`:
   - Entry shape:
     ```json
     {
       "item_id": "uuid",
       "ambiguity_type": "ambiguous_target | ambiguous_date | conflicting_update | unauthorized_claim",
       "reason": "Two active GET 206 deadlines exist (Report and Assignment)",
       "candidate_deadline_ids": ["uuid-1", "uuid-2"],
       "proposed_patch": { "course_code": "GET 206", "due_at": "2026-12-04T17:00:00+01:00" },
       "raw_text": "GET 206 is moved to Friday 5pm",
       "source_message_id": "msg_102",
       "sender_id": "234...@c.us",
       "sender_is_admin": true,
       "status": "unresolved",
       "created_at": "2026-12-01T10:00:00Z",
       "expires_at": "2026-12-08T10:00:00Z"
     }
     ```
4. **`message_relationships` (JSONB array):**
   - Directed edges: `{ from_message_id, to_message_id, relation_type: "reply_to" | "clarifies" | "contradicts" | "corroborates" | "supersedes", target_item_id, created_at }`.
5. **`processing_history` (JSONB array, bounded audit log):**
   - `{ message_id, action, outcome: "applied" | "held_unresolved" | "resolved_pending" | "ignored" | "context_only", details, processed_at }`.

### Option C Reconciliation Rules
1. **Safe & Unambiguous + Authorized Sender:** Apply immediately via `deadlines.create` / `deadlines.update`. Record in `extracted_facts` and `processing_history` (`outcome: "applied"`). Mark `raw_messages.processing_status = 'processed'`.
2. **Ambiguous / Conflicting / Unauthorized Sender:** Do **NOT** mutate `deadlines`. Push entry to `conversation_state.unresolved_items`, record `processing_history` (`outcome: "held_unresolved"`), and mark `raw_messages.processing_status = 'deferred'`.
3. **Clarification / Reply-To Arrives:**
   - Match incoming message via `reply_to_message_id` or `course_code` + `rolling_history` context against `unresolved_items` (`status = 'unresolved'`).
   - If the clarifying message resolves the ambiguity (and is from an authorized sender, or corroborates/clarifies an admin's earlier ambiguous post), apply the resolved update to `deadlines` (and cascade to `reminders` if `due_at` changed), mark `unresolved_items[i].status = 'resolved'`, append a `clarifies` edge in `message_relationships`, and log `outcome: "resolved_pending"`.
   - Optimistic concurrency: Update `conversation_state` using `WHERE chat_id = $1 AND scope_key = $2 AND version = $3` (`version = version + 1`) to prevent race conditions during message bursts.

---

## Multi-Turn Walkthrough: `GET 206` / `GET 102` / `GET 210` Scenario

Demonstrates flat deadlines, group-admin auth, regular member context saving, Option C reconciliation, and unified reminder rescheduling across 3 turns in a monitored group (`chat_id = 120363...@g.us`):

1. **Turn 1 — Admin posts multi-course, partially ambiguous message (`msg_1`):**
   - Sender: `Wisdom` (`is_authorized = true`, `role = 'group_admin'`).
   - Text: *"GET 102 assignment is due Wednesday 12pm. Also GET 206 and GET 210 have submissions next week, will confirm exact days."*
   - **Actions:**
     - `raw_messages`: Saved (`sender_is_admin = true`).
     - `deadlines.create`: **Safe update applied immediately** for `GET 102 Assignment` (`type = 'assignment'`, `due_at = Wednesday 12:00`, `status = 'active'`).
     - `reminders.create`: Linked `relative_offset` reminder created (`1440` mins = 1 day before Wednesday 12pm).
     - `conversation_state`: `GET 206` and `GET 210` have vague `"next week"` dates and unspecified types -> **Option C holds 2 entries in `unresolved_items`** (`ambiguity_type: "ambiguous_date"`), **no** `deadlines` rows created for them yet.

2. **Turn 2 — Regular member asks/comments (`msg_2`, `reply_to_message_id = msg_1`):**
   - Sender: `Tunde` (`is_authorized = false`, `role = 'member'`).
   - Text: *"Isn't GET 206 the lab report due Friday 5pm?"*
   - **Actions:**
     - `raw_messages`: **Saved for context** (`sender_is_admin = false`).
     - `conversation_state.rolling_history`: Appended with `reply_to_message_id = msg_1`.
     - `conversation_state.message_relationships`: Adds `{ from: msg_2, to: msg_1, relation_type: "reply_to" }`.
     - **No `deadlines` mutation** (sender is not authorized, and phrasing is a question). Held/linked as context on the `GET 206` unresolved item.

3. **Turn 3 — Admin replies confirming (`msg_3`, `reply_to_message_id = msg_2`):**
   - Sender: `Wisdom` (`is_authorized = true`, `role = 'group_admin'`).
   - Text: *"Yes, GET 206 lab report is Friday 5pm. GET 210 project is Monday 9am, and GET 102 is pushed to Thursday 12pm."*
   - **Actions:**
     - `raw_messages`: Saved (`sender_is_admin = true`).
     - **Option C Reconciliation resolves:**
       - `deadlines.create`: Standalone flat record `GET 206 Lab Report` (`type = 'report'`, `due_at = Friday 5pm`).
       - `deadlines.create`: Standalone flat record `GET 210 Project` (`type = 'project'`, `due_at = Monday 9am`) — completely independent of `GET 206` and `GET 102` (no components).
       - `deadlines.update`: Updates `GET 102 Assignment` `due_at` from Wednesday 12pm -> Thursday 12pm. **Cascading side effect:** `reminders` automatically recalculates the linked `relative_offset` reminder's `next_run_at` to Wednesday 12pm (1 day before Thursday 12pm)!
     - `conversation_state`: Marks `GET 206` and `GET 210` `unresolved_items` as `resolved`, adds `clarifies` edges in `message_relationships`, updates `extracted_facts`, and logs `resolved_pending` in `processing_history`.
