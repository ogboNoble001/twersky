require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'live_simulation.log');
fs.mkdirSync(LOG_DIR, { recursive: true });
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'w' });

function writeLogLine(level, args) {
  const line = `[${new Date().toISOString()}] [${level}] ${args
    .map(a => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}`;
  logStream.write(line + '\n');
}

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);
console.log = (...args) => {
  origLog(...args);
  writeLogLine('INFO', args);
};
console.warn = (...args) => {
  origWarn(...args);
  writeLogLine('WARN', args);
};
console.error = (...args) => {
  origError(...args);
  writeLogLine('ERROR', args);
};

// Stub WAHA network calls in-process BEFORE requiring orchestrator/webhook
const SIM_GROUP_ID = 'SIM_GROUP_001@g.us';
const SIM_GROUP_NAME = 'SIM 300LVL Computer Engineering';
const ADMIN_JID = '2348000000001@c.us';
const MEMBER_JID = '2348000000002@c.us';

const outboundMessages = [];
const wahaPath = require.resolve('../src/services/waha');
require(wahaPath);
require.cache[wahaPath].exports = {
  WAHA_API_URL: 'http://stubbed-waha.local',
  WAHA_SESSION: 'default',
  normalizeParticipant: p => ({
    sender_id: p.id,
    sender_alt_id: p.pn || null,
    sender_name: p.pushName || null,
    role: p.isAdmin ? 'group_admin' : 'member',
    is_admin: Boolean(p.isAdmin)
  }),
  async sendTextMessage(chatId, text) {
    outboundMessages.push({ chatId, text, at: new Date().toISOString() });
    console.log(`[WhatsApp Outbound] To=${chatId}\n${text}\n---`);
    return { key: { id: `sim_out_${outboundMessages.length}` } };
  },
  async getWhatsAppGroups() {
    return [{ chat_id: SIM_GROUP_ID, name: SIM_GROUP_NAME, member_count: 2 }];
  },
  async getChatMessages() {
    return [];
  },
  async getGroupInfo(chatId) {
    if (chatId !== SIM_GROUP_ID) return null;
    return {
      id: SIM_GROUP_ID,
      subject: SIM_GROUP_NAME,
      participants: [
        { id: ADMIN_JID, isAdmin: true, pushName: 'Wisdom (Admin)' },
        { id: MEMBER_JID, isAdmin: false, pushName: 'Tunde (Member)' }
      ]
    };
  },
  async getGroupParticipants(chatId) {
    if (chatId !== SIM_GROUP_ID) return [];
    return [
      { sender_id: ADMIN_JID, sender_alt_id: null, sender_name: 'Wisdom (Admin)', role: 'group_admin', is_admin: true },
      { sender_id: MEMBER_JID, sender_alt_id: null, sender_name: 'Tunde (Member)', role: 'member', is_admin: false }
    ];
  },
  async getGroupAdmins(chatId) {
    const all = await this.getGroupParticipants(chatId);
    return all.filter(p => p.is_admin);
  }
};

const supabase = require('../src/db/client');
const monitoredSources = require('../src/tools/monitoredSources');
const conversationState = require('../src/services/conversationState');
const webhookRouter = require('../src/routes/webhook');

const RUN_TAG = Date.now();
const MSG_IDS = [
  `SIM_MSG_1_${RUN_TAG}`,
  `SIM_MSG_2_${RUN_TAG}`,
  `SIM_MSG_3_${RUN_TAG}`,
  `SIM_MSG_4_${RUN_TAG}`,
  `SIM_MSG_5_${RUN_TAG}`
];

async function logDbState(label) {
  const [{ data: dls }, { data: rems }, { data: state }] = await Promise.all([
    supabase
      .from('deadlines')
      .select('id, course_code, title, type, due_at, date_text, status')
      .eq('source_chat_id', SIM_GROUP_ID)
      .order('created_at', { ascending: true }),
    supabase
      .from('reminders')
      .select('id, topic, course_code, deadline_id, schedule_type, status')
      .eq('source_chat_id', SIM_GROUP_ID),
    supabase
      .from('conversation_state')
      .select('version, unresolved_items, extracted_facts, processing_history')
      .eq('chat_id', SIM_GROUP_ID)
      .maybeSingle()
  ]);

  console.log(`[DB State] (${label}) deadlines=${JSON.stringify(dls || [])}`);
  console.log(`[DB State] (${label}) reminders=${JSON.stringify(rems || [])}`);
  console.log(
    `[DB State] (${label}) conversation_state=${JSON.stringify({
      version: state?.version || 0,
      unresolved_count: (state?.unresolved_items || []).filter(i => i.status === 'unresolved').length,
      unresolved_items: state?.unresolved_items || [],
      extracted_facts: state?.extracted_facts || []
    })}`
  );
}

async function cleanup(origPrefName) {
  const { data: dls } = await supabase.from('deadlines').select('id').eq('source_chat_id', SIM_GROUP_ID);
  if (dls && dls.length > 0) {
    const ids = dls.map(d => d.id);
    await supabase.from('reminders').delete().in('deadline_id', ids);
    await supabase.from('deadlines').delete().in('id', ids);
  }
  await supabase.from('reminders').delete().eq('source_chat_id', SIM_GROUP_ID);
  await supabase.from('conversation_state').delete().eq('chat_id', SIM_GROUP_ID);
  await supabase.from('raw_messages').delete().eq('chat_id', SIM_GROUP_ID);
  await supabase.from('group_authorizations').delete().eq('chat_id', SIM_GROUP_ID);
  await supabase.from('monitored_chats').delete().eq('chat_id', SIM_GROUP_ID);

  if (origPrefName !== undefined) {
    await supabase
      .from('monitored_chats')
      .update({ name: origPrefName })
      .eq('chat_id', 'user_preferences');
  }

  const [{ count: mc }, { count: rm }, { count: dl }, { count: cs }] = await Promise.all([
    supabase.from('monitored_chats').select('chat_id', { count: 'exact', head: true }).eq('chat_id', SIM_GROUP_ID),
    supabase.from('raw_messages').select('id', { count: 'exact', head: true }).eq('chat_id', SIM_GROUP_ID),
    supabase.from('deadlines').select('id', { count: 'exact', head: true }).eq('source_chat_id', SIM_GROUP_ID),
    supabase.from('conversation_state').select('id', { count: 'exact', head: true }).eq('chat_id', SIM_GROUP_ID)
  ]);

  console.log(`[DB Cleanup] Verified remaining SIM_ rows: monitored_chats=${mc}, raw_messages=${rm}, deadlines=${dl}, conversation_state=${cs}`);
}

async function run() {
  console.log(`=== Twersky Live Simulation (REAL LLM + REAL Supabase, Stubbed WAHA) ===`);
  const { data: prefRow } = await supabase
    .from('monitored_chats')
    .select('name')
    .eq('chat_id', 'user_preferences')
    .maybeSingle();
  const origPrefName = prefRow?.name;

  try {
    // Seed temporary monitored group + admin
    const seed = await monitoredSources.add_source({
      chat_id: SIM_GROUP_ID,
      name: SIM_GROUP_NAME,
      auto_track: true
    });
    assert.equal(seed.success, true, seed.error);
    console.log(`[Setup] Seeded ${SIM_GROUP_ID} with admin_sync.synced=${seed.admin_sync.synced}`);

    // Helper to run gateway + synchronous authorized group pipeline
    async function sendGroupTurn(msgId, senderJid, senderName, body, tsOffset) {
      let capturedArgs = null;
      const gwRes = await webhookRouter.processIncomingWebhook(
        {
          event: 'message',
          payload: {
            id: msgId,
            from: SIM_GROUP_ID,
            participant: senderJid,
            body,
            timestamp: Math.floor(Date.now() / 1000) + tsOffset,
            _data: { pushName: senderName }
          }
        },
        {
          onAuthorizedGroupMessage: async args => {
            capturedArgs = args;
          }
        }
      );
      console.log(`[Gateway] msgId=${msgId} sender=${senderJid} -> ${JSON.stringify(gwRes.body)}`);

      if (capturedArgs) {
        console.log(`[Context] Building context window for ${SIM_GROUP_ID}...`);
        const pipeRes = await webhookRouter.runAuthorizedGroupPipeline(capturedArgs);
        console.log(`[ToolCall] Pipeline result: ${JSON.stringify(pipeRes)}`);
        return { gwRes, pipeRes };
      }
      return { gwRes, pipeRes: null };
    }

    // Turn 1: Regular member chatter
    console.log('\n--- TURN 1: Regular Member Chatter ---');
    const t1 = await sendGroupTurn(MSG_IDS[0], MEMBER_JID, 'Tunde', 'lol anyone at the cafeteria?', 1);
    assert.equal(t1.gwRes.body.status, 'saved_context_only');
    assert.equal(t1.pipeRes, null, 'Regular member chatter must NOT trigger LLM');
    await logDbState('After Turn 1');

    // Turn 2: Admin posts GET 206 exam & manual announcement
    console.log('\n--- TURN 2: Admin Announces GET 206 Exam & Manual ---');
    await sendGroupTurn(
      MSG_IDS[1],
      ADMIN_JID,
      'Wisdom',
      'GET 206 exam is tomorrow at FWT Theatre. Outstanding students for manual should message me.',
      2
    );
    await logDbState('After Turn 2');

    // Turn 3: Admin posts ambiguous message
    console.log('\n--- TURN 3: Admin Posts Ambiguous GET Manual Submission ---');
    await sendGroupTurn(MSG_IDS[2], ADMIN_JID, 'Wisdom', 'GET manual submission will be Friday', 3);
    await logDbState('After Turn 3');

    // Turn 4: Admin clarifies GET 102 & GET 210
    console.log('\n--- TURN 4: Admin Clarifies GET 102 & GET 210 ---');
    await sendGroupTurn(
      MSG_IDS[3],
      ADMIN_JID,
      'Wisdom',
      'I meant GET 102 for Friday; GET 210 has no date, just fill and keep it',
      4
    );
    await logDbState('After Turn 4');

    // Turn 5: Owner DM
    console.log('\n--- TURN 5: Owner DM ("what deadlines do I have?") ---');
    const ownerPhone = process.env.USER_PHONE_NUMBER || '2349150573885';
    const ownerJid = ownerPhone.includes('@') ? ownerPhone : `${ownerPhone}@c.us`;
    const gw5 = await webhookRouter.processIncomingWebhook({
      event: 'message',
      payload: {
        id: MSG_IDS[4],
        from: ownerJid,
        body: 'what deadlines do I have?',
        timestamp: Math.floor(Date.now() / 1000) + 5
      }
    });
    console.log(`[Gateway] Owner DM -> ${JSON.stringify(gw5.body)}`);
    assert.equal(gw5.body.status, 'orchestrated');

    console.log('\n=== Simulation Complete ===');
  } finally {
    await cleanup(origPrefName);
    logStream.end();
  }
}

run().catch(err => {
  console.error('[Simulation] FAILED:', err);
  process.exit(1);
});
