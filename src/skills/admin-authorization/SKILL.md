---
name: admin_authorization
description: Control group-specific sender authorization for creating or modifying deadlines and reminders, with WhatsApp group admin sync and manual overrides.
---

# Tool 2: `admin_authorization` (Admin Authorization)

Controls who is authorized to mutate deadlines or reminders from monitored group messages in `public.group_authorizations`.

## Core Rules
1. **Strictly Group-Specific:** Authorization is scoped to `(chat_id, sender_id)`. Admin status in Group A grants zero authority in Group B.
2. **WhatsApp Group Admins Authorized by Default:** When `monitored_chats.admin_auth_mode = 'group_admins_default'`, WhatsApp `admin` / `superadmin` participants are automatically authorized (`source = 'whatsapp_sync'`).
3. **Manual Overrides Preserved:** `grant_member` and `revoke_member` write `source = 'manual_override'`. Subsequent `sync_group_admins` runs skip rows with `source = 'manual_override'`.
4. **LID & Alt-ID Compatibility:** Sender matching checks both `sender_id` (`@c.us` or `@lid`) and `sender_alt_id` (`participantAlt` / `remoteJidAlt`). Non-`@lid` phone digits are normalized without cross-matching `@lid` digits against `@c.us`.
5. **Regular Members Still Saved for Context:** Non-authorized members' messages are still stored in `raw_messages` and `conversation_state.rolling_history`, but cannot directly mutate `deadlines`.

## Functions

### `sync_group_admins({ chat_id })`
Fetches group metadata from WAHA and upserts WhatsApp admins (`source = 'whatsapp_sync'`), skipping `manual_override` rows, and updates `monitored_chats.last_synced_at`.
- **Required:** `chat_id` (string)
- **Returns:** `{ success: true, waha_reachable: boolean, synced: number, skipped_overrides: number, admins?: [...] }` (gracefully returns `waha_reachable: false` if WAHA is offline)

### `check_authorization({ chat_id, sender_id, sender_alt_id })`
Deterministically checks whether a sender is authorized in `chat_id`.
- **Required:** `chat_id` (string), and at least one of `sender_id` or `sender_alt_id`
- **Behavior:**
  - If `admin_auth_mode === 'open'`, returns `is_authorized: true` (`source: 'open_group'`).
  - Matches `group_authorizations` on `sender_id` / `sender_alt_id`.
  - If no DB row exists and `admin_auth_mode === 'group_admins_default'`, performs on-demand WAHA participant check and seeds admin if matched.
  - Otherwise denies (`is_authorized: false, source: 'default_deny'`).
- **Returns:** `{ is_authorized: boolean, role: string, source: string, permissions: { can_create_deadlines, can_update_deadlines, can_configure_reminders }, record? }`

### `grant_member({ chat_id, sender_id, sender_alt_id, sender_name, notes })`
Promotes a regular member (e.g., class rep) with `role = 'authorized_member'`, `source = 'manual_override'`, `is_authorized = true`, and all `can_* = true`.
- **Required:** `chat_id`, `sender_id`
- **Returns:** `{ success: true, authorization }`

### `revoke_member({ chat_id, sender_id, notes })`
Revokes a member or admin with `role = 'revoked'`, `source = 'manual_override'`, `is_authorized = false`, and all `can_* = false`.
- **Required:** `chat_id`, `sender_id`
- **Returns:** `{ success: true, authorization }`

### `list_authorized({ chat_id, include_revoked })`
Lists authorization records for `chat_id`.
- **Required:** `chat_id`
- **Optional:** `include_revoked` (boolean, default `false`)
- **Returns:** `{ success: true, authorizations: [...] }`

## Examples
- Promote a class rep: `grant_member({ chat_id: "120363123456@g.us", sender_id: "2348012345678@c.us", sender_name: "Tunde", notes: "Class rep" })`
- Revoke an admin: `revoke_member({ chat_id: "120363123456@g.us", sender_id: "2348099999999@c.us", notes: "No longer course coordinator" })`
- Check sender with LID: `check_authorization({ chat_id: "120363123456@g.us", sender_id: "987654321@lid", sender_alt_id: "2348012345678@c.us" })`
