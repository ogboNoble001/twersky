---
name: monitored_sources
description: Manage which WhatsApp groups Twersky listens to, stores messages from, and how group-level defaults are configured.
---

# Tool 1: `monitored_sources` (Monitored Sources)

Controls which WhatsApp groups Twersky monitors in `public.monitored_chats`.

## Core Rules
1. **Group-Only Management:** Only `chat_type = 'group'` records are managed. The internal `chat_id = 'user_preferences'` sentinel (`chat_type = 'preferences'`) is strictly excluded and cannot be modified or removed through this tool.
2. **Soft Removal:** `remove_source` sets `is_active = false` so historical `raw_messages`, `deadlines`, and `group_authorizations` remain intact.
3. **Auto-Seed Admins on Add:** `add_source` automatically calls `admin_authorization.sync_group_admins` for the added `chat_id`.

## Functions

### `list_available_groups()`
Discovers live WhatsApp groups via WAHA (`getWhatsAppGroups`) and merges them with `monitored_chats`.
- **Arguments:** none
- **Returns:** `{ success: true, waha_reachable: boolean, groups: [{ chat_id, name, member_count, is_monitored, is_active, auto_track, admin_auth_mode }] }`

### `list_monitored({ active_only })`
Lists configured monitored groups from `monitored_chats`.
- **Arguments:**
  - `active_only` (boolean, optional, default `true`) — set `false` to include inactive/removed groups
- **Returns:** `{ success: true, sources: [...] }`

### `add_source({ chat_id, name, auto_track, admin_auth_mode, default_reminder_config, linked_chat_id, metadata })`
Adds or reactivates a WhatsApp group in `monitored_chats` (`is_active = true`, `chat_type = 'group'`) and syncs group admins.
- **Required:** `chat_id` (string, e.g. `"120363001@g.us"`), `name` (string)
- **Optional:**
  - `auto_track` (boolean, default `false`)
  - `admin_auth_mode` (string, default `'group_admins_default'` — `'group_admins_default' | 'open' | 'strict'`)
  - `default_reminder_config` (object, default `{}`)
  - `linked_chat_id` (string | null, default `null`)
  - `metadata` (object, default `{}`)
- **Validation:** Rejects missing `chat_id`/`name` and rejects `chat_id === 'user_preferences'`.
- **Returns:** `{ success: true, source, admin_sync }`

### `update_source({ chat_id, name, is_active, auto_track, admin_auth_mode, default_reminder_config, linked_chat_id, metadata })`
Updates configuration fields on an existing monitored group.
- **Required:** `chat_id` (string) and at least one mutable field
- **Validation:** Rejects `chat_id === 'user_preferences'` or empty patch; returns error if `chat_id` not found.
- **Returns:** `{ success: true, source }`

### `remove_source({ chat_id })`
Soft-disables a monitored group (`is_active = false`).
- **Required:** `chat_id` (string)
- **Validation:** Rejects `chat_id === 'user_preferences'`; returns error if `chat_id` not found.
- **Returns:** `{ success: true, source }`

## Examples
- Discover groups: `list_available_groups()`
- Start monitoring a class group: `add_source({ chat_id: "120363123456@g.us", name: "300LVL Computer Engineering", auto_track: true })`
- Pause monitoring without losing history: `remove_source({ chat_id: "120363123456@g.us" })`
