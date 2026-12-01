const supabase = require('../db/client');
const { getWhatsAppGroups } = require('../services/waha');
const { sync_group_admins } = require('./adminAuthorization');

const PREFERENCES_CHAT_ID = 'user_preferences';

/**
 * Tool 1: Monitored Sources (`monitored_sources`)
 * Manages which WhatsApp groups/chats Twersky listens to and stores messages from.
 */

async function list_available_groups({ getWhatsAppGroupsFn = getWhatsAppGroups } = {}) {
  const [liveGroups, dbResult] = await Promise.all([
    getWhatsAppGroupsFn(),
    supabase
      .from('monitored_chats')
      .select('chat_id, name, chat_type, is_active, auto_track, admin_auth_mode, last_synced_at')
      .eq('chat_type', 'group')
      .neq('chat_id', PREFERENCES_CHAT_ID)
  ]);

  if (dbResult.error) {
    return { error: dbResult.error.message };
  }

  const dbMap = new Map((dbResult.data || []).map(row => [row.chat_id, row]));
  const groups = (liveGroups || []).map(g => {
    const existing = dbMap.get(g.chat_id);
    return {
      chat_id: g.chat_id,
      name: g.name || existing?.name || g.chat_id,
      member_count: g.member_count || 0,
      is_monitored: Boolean(existing),
      is_active: existing ? Boolean(existing.is_active) : false,
      auto_track: existing ? Boolean(existing.auto_track) : false,
      admin_auth_mode: existing?.admin_auth_mode || 'group_admins_default'
    };
  });

  return {
    success: true,
    waha_reachable: Array.isArray(liveGroups) && liveGroups.length > 0,
    groups
  };
}

async function list_monitored({ active_only = true } = {}) {
  let query = supabase
    .from('monitored_chats')
    .select('*')
    .eq('chat_type', 'group')
    .neq('chat_id', PREFERENCES_CHAT_ID)
    .order('name', { ascending: true });

  if (active_only !== false) {
    query = query.eq('is_active', true);
  }

  const { data, error } = await query;
  if (error) return { error: error.message };

  return { success: true, sources: data || [] };
}

async function add_source({
  chat_id,
  name,
  auto_track = false,
  admin_auth_mode = 'group_admins_default',
  default_reminder_config = {},
  linked_chat_id = null,
  metadata = {},
  getGroupInfoFn
} = {}) {
  if (!chat_id || !name) {
    return { error: 'chat_id and name are required.' };
  }
  if (chat_id === PREFERENCES_CHAT_ID) {
    return { error: 'Cannot modify user_preferences sentinel via monitored_sources.' };
  }

  const { data, error } = await supabase
    .from('monitored_chats')
    .upsert(
      {
        chat_id,
        name: String(name).trim(),
        chat_type: 'group',
        is_active: true,
        auto_track: Boolean(auto_track),
        admin_auth_mode: admin_auth_mode || 'group_admins_default',
        default_reminder_config: default_reminder_config || {},
        linked_chat_id: linked_chat_id || null,
        metadata: metadata || {}
      },
      { onConflict: 'chat_id' }
    )
    .select()
    .single();

  if (error) return { error: error.message };

  const adminSync = await sync_group_admins({ chat_id, getGroupInfoFn });
  return {
    success: true,
    source: data,
    admin_sync: adminSync
  };
}

async function update_source({
  chat_id,
  name,
  is_active,
  auto_track,
  admin_auth_mode,
  default_reminder_config,
  linked_chat_id,
  metadata
} = {}) {
  if (!chat_id) {
    return { error: 'chat_id is required.' };
  }
  if (chat_id === PREFERENCES_CHAT_ID) {
    return { error: 'Cannot modify user_preferences sentinel via monitored_sources.' };
  }

  const patch = {};
  if (name !== undefined) patch.name = String(name).trim();
  if (is_active !== undefined) patch.is_active = Boolean(is_active);
  if (auto_track !== undefined) patch.auto_track = Boolean(auto_track);
  if (admin_auth_mode !== undefined) patch.admin_auth_mode = admin_auth_mode;
  if (default_reminder_config !== undefined) patch.default_reminder_config = default_reminder_config;
  if (linked_chat_id !== undefined) patch.linked_chat_id = linked_chat_id;
  if (metadata !== undefined) patch.metadata = metadata;

  if (Object.keys(patch).length === 0) {
    return { error: 'No fields provided to update.' };
  }

  const { data, error } = await supabase
    .from('monitored_chats')
    .update(patch)
    .eq('chat_id', chat_id)
    .neq('chat_type', 'preferences')
    .select()
    .maybeSingle();

  if (error) return { error: error.message };
  if (!data) return { error: `Monitored source not found: ${chat_id}` };

  return { success: true, source: data };
}

async function remove_source({ chat_id } = {}) {
  if (!chat_id) {
    return { error: 'chat_id is required.' };
  }
  if (chat_id === PREFERENCES_CHAT_ID) {
    return { error: 'Cannot remove user_preferences sentinel.' };
  }

  const { data, error } = await supabase
    .from('monitored_chats')
    .update({ is_active: false })
    .eq('chat_id', chat_id)
    .neq('chat_type', 'preferences')
    .select()
    .maybeSingle();

  if (error) return { error: error.message };
  if (!data) return { error: `Monitored source not found: ${chat_id}` };

  return { success: true, source: data };
}

/**
 * Deterministic gateway lookup for active monitored sources.
 */
async function get_monitored_source(chatId, { allowDm = false } = {}) {
  if (!chatId || chatId === PREFERENCES_CHAT_ID) return null;

  let query = supabase
    .from('monitored_chats')
    .select('*')
    .eq('chat_id', chatId)
    .eq('is_active', true)
    .neq('chat_type', 'preferences');

  if (!allowDm) {
    query = query.eq('chat_type', 'group');
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error('[MonitoredSources] Error checking monitored_chats:', error.message);
    return null;
  }
  return data || null;
}

module.exports = {
  list_available_groups,
  list_monitored,
  add_source,
  update_source,
  remove_source,
  get_monitored_source
};
