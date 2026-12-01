const supabase = require('../db/client');
const { getGroupInfo, getGroupParticipants, normalizeParticipant } = require('../services/waha');
const { normalizePhone } = require('../utils/helpers');

/**
 * Matches a group_authorizations row (or WAHA participant) against sender_id / sender_alt_id.
 * Handles exact JID matches (@c.us or @lid) and @c.us phone digit normalization,
 * without cross-matching @lid digits against @c.us digits.
 */
function matchesSender(record, senderId, senderAltId = null) {
  if (!record) return false;
  const recordIds = [record.sender_id, record.sender_alt_id].filter(Boolean);
  const queryIds = [senderId, senderAltId].filter(Boolean);

  for (const q of queryIds) {
    if (recordIds.includes(q)) return true;
  }

  const recordPhones = recordIds.filter(id => !id.endsWith('@lid')).map(normalizePhone).filter(Boolean);
  const queryPhones = queryIds.filter(id => !id.endsWith('@lid')).map(normalizePhone).filter(Boolean);

  for (const qp of queryPhones) {
    if (recordPhones.includes(qp)) return true;
  }

  return false;
}

/**
 * Tool 2: Admin Authorization (`admin_authorization`)
 * Controls group-specific authorization for creating/modifying deadlines and reminders.
 */

async function sync_group_admins({ chat_id, getGroupInfoFn = getGroupInfo } = {}) {
  if (!chat_id) {
    return { error: 'chat_id is required.' };
  }

  const info = await getGroupInfoFn(chat_id);
  if (!info) {
    return {
      success: true,
      waha_reachable: false,
      synced: 0,
      skipped_overrides: 0,
      message: 'WAHA unreachable or group metadata unavailable; skipped admin sync.'
    };
  }

  const rawList = Array.isArray(info)
    ? info
    : (info.participants || info.groupMetadata?.participants || []);
  const participants = Array.isArray(rawList)
    ? rawList.map(normalizeParticipant).filter(p => Boolean(p.sender_id))
    : [];
  const admins = participants.filter(p => p.is_admin);

  const { data: existingRows, error: fetchErr } = await supabase
    .from('group_authorizations')
    .select('*')
    .eq('chat_id', chat_id);

  if (fetchErr) {
    return { error: fetchErr.message };
  }

  const now = new Date().toISOString();
  let synced = 0;
  let skippedOverrides = 0;
  const syncedAdmins = [];

  for (const admin of admins) {
    const existingOverride = (existingRows || []).find(
      row => row.source === 'manual_override' && matchesSender(row, admin.sender_id, admin.sender_alt_id)
    );

    if (existingOverride) {
      skippedOverrides += 1;
      continue;
    }

    const { data: upserted, error: upsertErr } = await supabase
      .from('group_authorizations')
      .upsert(
        {
          chat_id,
          sender_id: admin.sender_id,
          sender_alt_id: admin.sender_alt_id,
          sender_name: admin.sender_name,
          role: admin.role,
          source: 'whatsapp_sync',
          is_authorized: true,
          can_create_deadlines: true,
          can_update_deadlines: true,
          can_configure_reminders: true,
          last_verified_at: now
        },
        { onConflict: 'chat_id,sender_id' }
      )
      .select()
      .single();

    if (upsertErr) {
      return { error: upsertErr.message };
    }

    synced += 1;
    syncedAdmins.push(upserted);
  }

  await supabase
    .from('monitored_chats')
    .update({ last_synced_at: now })
    .eq('chat_id', chat_id);

  return {
    success: true,
    waha_reachable: true,
    synced,
    skipped_overrides: skippedOverrides,
    admins: syncedAdmins
  };
}

async function check_authorization({
  chat_id,
  sender_id,
  sender_alt_id = null,
  getGroupParticipantsFn = getGroupParticipants
} = {}) {
  if (!chat_id || (!sender_id && !sender_alt_id)) {
    return {
      is_authorized: false,
      role: 'member',
      source: 'invalid_input',
      permissions: {
        can_create_deadlines: false,
        can_update_deadlines: false,
        can_configure_reminders: false
      }
    };
  }

  const { data: groupRow } = await supabase
    .from('monitored_chats')
    .select('admin_auth_mode')
    .eq('chat_id', chat_id)
    .maybeSingle();

  const authMode = groupRow?.admin_auth_mode || 'group_admins_default';
  if (authMode === 'open') {
    return {
      is_authorized: true,
      role: 'member',
      source: 'open_group',
      permissions: {
        can_create_deadlines: true,
        can_update_deadlines: true,
        can_configure_reminders: true
      }
    };
  }

  const { data: authRows, error } = await supabase
    .from('group_authorizations')
    .select('*')
    .eq('chat_id', chat_id);

  if (error) {
    console.error('[AdminAuth] Error querying group_authorizations:', error.message);
  }

  const matched = (authRows || []).find(row => matchesSender(row, sender_id, sender_alt_id));
  if (matched) {
    return {
      is_authorized: Boolean(matched.is_authorized),
      role: matched.role,
      source: matched.source,
      permissions: {
        can_create_deadlines: Boolean(matched.can_create_deadlines),
        can_update_deadlines: Boolean(matched.can_update_deadlines),
        can_configure_reminders: Boolean(matched.can_configure_reminders)
      },
      record: matched
    };
  }

  // On-demand WAHA participant check if no DB row exists yet
  if (authMode === 'group_admins_default') {
    const participants = await getGroupParticipantsFn(chat_id);
    const wahaMatch = (participants || []).find(p => matchesSender(p, sender_id, sender_alt_id));
    if (wahaMatch && wahaMatch.is_admin) {
      const now = new Date().toISOString();
      const { data: seeded } = await supabase
        .from('group_authorizations')
        .upsert(
          {
            chat_id,
            sender_id: wahaMatch.sender_id,
            sender_alt_id: wahaMatch.sender_alt_id || sender_alt_id,
            sender_name: wahaMatch.sender_name,
            role: wahaMatch.role,
            source: 'whatsapp_sync',
            is_authorized: true,
            can_create_deadlines: true,
            can_update_deadlines: true,
            can_configure_reminders: true,
            last_verified_at: now
          },
          { onConflict: 'chat_id,sender_id' }
        )
        .select()
        .maybeSingle();

      return {
        is_authorized: true,
        role: wahaMatch.role,
        source: 'whatsapp_sync',
        permissions: {
          can_create_deadlines: true,
          can_update_deadlines: true,
          can_configure_reminders: true
        },
        record: seeded || null
      };
    }
  }

  return {
    is_authorized: false,
    role: 'member',
    source: 'default_deny',
    permissions: {
      can_create_deadlines: false,
      can_update_deadlines: false,
      can_configure_reminders: false
    }
  };
}

async function grant_member({
  chat_id,
  sender_id,
  sender_alt_id = null,
  sender_name = null,
  notes = null
} = {}) {
  if (!chat_id || !sender_id) {
    return { error: 'chat_id and sender_id are required.' };
  }

  const { data, error } = await supabase
    .from('group_authorizations')
    .upsert(
      {
        chat_id,
        sender_id,
        sender_alt_id: sender_alt_id || null,
        sender_name: sender_name || null,
        role: 'authorized_member',
        source: 'manual_override',
        is_authorized: true,
        can_create_deadlines: true,
        can_update_deadlines: true,
        can_configure_reminders: true,
        notes: notes || null,
        last_verified_at: new Date().toISOString()
      },
      { onConflict: 'chat_id,sender_id' }
    )
    .select()
    .single();

  if (error) return { error: error.message };
  return { success: true, authorization: data };
}

async function revoke_member({ chat_id, sender_id, notes = null } = {}) {
  if (!chat_id || !sender_id) {
    return { error: 'chat_id and sender_id are required.' };
  }

  const { data, error } = await supabase
    .from('group_authorizations')
    .upsert(
      {
        chat_id,
        sender_id,
        role: 'revoked',
        source: 'manual_override',
        is_authorized: false,
        can_create_deadlines: false,
        can_update_deadlines: false,
        can_configure_reminders: false,
        notes: notes || null,
        last_verified_at: new Date().toISOString()
      },
      { onConflict: 'chat_id,sender_id' }
    )
    .select()
    .single();

  if (error) return { error: error.message };
  return { success: true, authorization: data };
}

async function list_authorized({ chat_id, include_revoked = false } = {}) {
  if (!chat_id) {
    return { error: 'chat_id is required.' };
  }

  let query = supabase
    .from('group_authorizations')
    .select('*')
    .eq('chat_id', chat_id)
    .order('created_at', { ascending: true });

  if (!include_revoked) {
    query = query.eq('is_authorized', true);
  }

  const { data, error } = await query;
  if (error) return { error: error.message };
  return { success: true, authorizations: data || [] };
}

module.exports = {
  sync_group_admins,
  check_authorization,
  grant_member,
  revoke_member,
  list_authorized,
  matchesSender
};
