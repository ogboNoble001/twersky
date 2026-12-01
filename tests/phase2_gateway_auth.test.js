require('dotenv').config();
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const { normalizeWahaMessage, isAuthorizedUser } = require('../src/utils/helpers');
const { normalizeParticipant, getGroupParticipants } = require('../src/services/waha');
const monitoredSources = require('../src/tools/monitoredSources');
const adminAuthorization = require('../src/tools/adminAuthorization');
const webhookRouter = require('../src/routes/webhook');

const RUN_ID = Date.now();
const GROUP_A = `test_phase2_a_${RUN_ID}@g.us`;
const GROUP_B = `test_phase2_b_${RUN_ID}@g.us`;
const UNMONITORED_GROUP = `test_phase2_unmon_${RUN_ID}@g.us`;

const ADMIN_1_CUS = `2348000000101@c.us`;
const ADMIN_2_LID = `101010101010@lid`;
const ADMIN_2_CUS = `2348000000102@c.us`;
const REGULAR_MEMBER_LID = `202020202020@lid`;
const REGULAR_MEMBER_CUS = `2348000000103@c.us`;

const MSG_IDS = [
  `test_msg_unmon_${RUN_ID}`,
  `test_msg_reg_${RUN_ID}`,
  `test_msg_adm_${RUN_ID}`
];

async function cleanup() {
  await supabase.from('raw_messages').delete().in('id', MSG_IDS);
  await supabase.from('group_authorizations').delete().in('chat_id', [GROUP_A, GROUP_B]);
  await supabase.from('monitored_chats').delete().in('chat_id', [GROUP_A, GROUP_B]);
}

async function run() {
  console.log(`[Test] Starting Phase 2 Gateway & Auth tests (RUN_ID=${RUN_ID})...`);

  try {
    // 1. WAHA participant normalization & graceful fallback
    console.log('1. Testing WAHA helpers...');
    const pAdmin = normalizeParticipant({
      id: ADMIN_2_LID,
      pn: ADMIN_2_CUS,
      pushName: 'Wisdom',
      isAdmin: true
    });
    assert.equal(pAdmin.sender_id, ADMIN_2_LID);
    assert.equal(pAdmin.sender_alt_id, ADMIN_2_CUS);
    assert.equal(pAdmin.role, 'group_admin');
    assert.equal(pAdmin.is_admin, true);

    const pSuper = normalizeParticipant({ id: ADMIN_1_CUS, admin: 'superadmin', name: 'Chief' });
    assert.equal(pSuper.role, 'superadmin');
    assert.equal(pSuper.is_admin, true);

    const pReg = normalizeParticipant({ id: REGULAR_MEMBER_CUS });
    assert.equal(pReg.role, 'member');
    assert.equal(pReg.is_admin, false);

    // Graceful fallback when WAHA group lookup fails/non-existent
    const fallbackParticipants = await getGroupParticipants(`nonexistent_${RUN_ID}@g.us`);
    assert.ok(Array.isArray(fallbackParticipants));

    // 2. Tool 1: monitored_sources + auto-seeding WAHA group admins
    console.log('2. Testing Tool 1 (monitored_sources)...');
    const mockGroupInfoA = async () => ({
      id: GROUP_A,
      subject: 'Phase 2 Test Group A',
      participants: [
        { id: ADMIN_1_CUS, admin: 'superadmin', pushName: 'Chief' },
        { id: ADMIN_2_LID, pn: ADMIN_2_CUS, isAdmin: true, pushName: 'Wisdom' },
        { id: REGULAR_MEMBER_LID, pn: REGULAR_MEMBER_CUS, isAdmin: false, pushName: 'Tunde' }
      ]
    });

    const addA = await monitoredSources.add_source({
      chat_id: GROUP_A,
      name: 'Phase 2 Test Group A',
      auto_track: true,
      getGroupInfoFn: mockGroupInfoA
    });
    assert.equal(addA.success, true, addA.error);
    assert.equal(addA.source.chat_id, GROUP_A);
    assert.equal(addA.source.is_active, true);
    assert.equal(addA.source.auto_track, true);
    assert.equal(addA.admin_sync.synced, 2);

    const addB = await monitoredSources.add_source({
      chat_id: GROUP_B,
      name: 'Phase 2 Test Group B',
      auto_track: false,
      getGroupInfoFn: async () => null // Simulate WAHA unreachable
    });
    assert.equal(addB.success, true, addB.error);
    assert.equal(addB.admin_sync.waha_reachable, false);

    const listed = await monitoredSources.list_monitored({ active_only: true });
    assert.equal(listed.success, true);
    assert.ok(listed.sources.some(s => s.chat_id === GROUP_A));
    assert.ok(listed.sources.some(s => s.chat_id === GROUP_B));
    assert.ok(!listed.sources.some(s => s.chat_id === 'user_preferences'), 'user_preferences must be excluded');

    const avail = await monitoredSources.list_available_groups({
      getWhatsAppGroupsFn: async () => [
        { chat_id: GROUP_A, name: 'Phase 2 Test Group A', member_count: 3 },
        { chat_id: UNMONITORED_GROUP, name: 'Unmonitored Group', member_count: 10 }
      ]
    });
    assert.equal(avail.success, true);
    const availA = avail.groups.find(g => g.chat_id === GROUP_A);
    const availU = avail.groups.find(g => g.chat_id === UNMONITORED_GROUP);
    assert.equal(availA.is_monitored, true);
    assert.equal(availA.is_active, true);
    assert.equal(availU.is_monitored, false);

    const updB = await monitoredSources.update_source({ chat_id: GROUP_B, auto_track: true });
    assert.equal(updB.success, true);
    assert.equal(updB.source.auto_track, true);

    const remB = await monitoredSources.remove_source({ chat_id: GROUP_B });
    assert.equal(remB.success, true);
    assert.equal(remB.source.is_active, false);

    const listedAfterRemove = await monitoredSources.list_monitored({ active_only: true });
    assert.ok(!listedAfterRemove.sources.some(s => s.chat_id === GROUP_B));

    // Re-enable Group B for cross-group isolation tests
    await monitoredSources.update_source({ chat_id: GROUP_B, is_active: true });

    // 3. Tool 2: admin_authorization
    console.log('3. Testing Tool 2 (admin_authorization)...');
    // Group A admin by @c.us
    const checkAdmin1InA = await adminAuthorization.check_authorization({
      chat_id: GROUP_A,
      sender_id: ADMIN_1_CUS
    });
    assert.equal(checkAdmin1InA.is_authorized, true);
    assert.equal(checkAdmin1InA.role, 'superadmin');

    // Group A admin by @lid or @c.us alt
    const checkAdmin2ByCus = await adminAuthorization.check_authorization({
      chat_id: GROUP_A,
      sender_id: ADMIN_2_CUS
    });
    assert.equal(checkAdmin2ByCus.is_authorized, true);

    // Group-specific isolation: Group A admin has ZERO authority in Group B
    const checkAdmin1InB = await adminAuthorization.check_authorization({
      chat_id: GROUP_B,
      sender_id: ADMIN_1_CUS,
      getGroupParticipantsFn: async () => []
    });
    assert.equal(checkAdmin1InB.is_authorized, false);

    // Regular member is unauthorized by default
    const checkRegInA = await adminAuthorization.check_authorization({
      chat_id: GROUP_A,
      sender_id: REGULAR_MEMBER_LID,
      sender_alt_id: REGULAR_MEMBER_CUS,
      getGroupParticipantsFn: async () => []
    });
    assert.equal(checkRegInA.is_authorized, false);

    // Grant regular member -> manual_override
    const grantRes = await adminAuthorization.grant_member({
      chat_id: GROUP_A,
      sender_id: REGULAR_MEMBER_LID,
      sender_alt_id: REGULAR_MEMBER_CUS,
      sender_name: 'Tunde',
      notes: 'Class rep'
    });
    assert.equal(grantRes.success, true);
    assert.equal(grantRes.authorization.source, 'manual_override');

    const checkGranted = await adminAuthorization.check_authorization({
      chat_id: GROUP_A,
      sender_id: REGULAR_MEMBER_CUS
    });
    assert.equal(checkGranted.is_authorized, true);
    assert.equal(checkGranted.role, 'authorized_member');

    // Revoke ADMIN_1_CUS -> manual_override
    const revokeRes = await adminAuthorization.revoke_member({
      chat_id: GROUP_A,
      sender_id: ADMIN_1_CUS,
      notes: 'Revoked for test'
    });
    assert.equal(revokeRes.success, true);
    assert.equal(revokeRes.authorization.is_authorized, false);

    // Re-sync WAHA admins: manual_override rows MUST NOT be overwritten
    const resync = await adminAuthorization.sync_group_admins({
      chat_id: GROUP_A,
      getGroupInfoFn: mockGroupInfoA
    });
    assert.equal(resync.success, true);
    assert.equal(resync.skipped_overrides, 1);

    const checkRevokedAfterSync = await adminAuthorization.check_authorization({
      chat_id: GROUP_A,
      sender_id: ADMIN_1_CUS
    });
    assert.equal(checkRevokedAfterSync.is_authorized, false);
    assert.equal(checkRevokedAfterSync.role, 'revoked');

    const listAuth = await adminAuthorization.list_authorized({ chat_id: GROUP_A, include_revoked: false });
    assert.equal(listAuth.success, true);
    assert.ok(!listAuth.authorizations.some(a => a.sender_id === ADMIN_1_CUS));

    const listAuthAll = await adminAuthorization.list_authorized({ chat_id: GROUP_A, include_revoked: true });
    assert.ok(listAuthAll.authorizations.some(a => a.sender_id === ADMIN_1_CUS && a.role === 'revoked'));

    // Reset REGULAR_MEMBER back to unauthorized (delete override) so Gateway test tests regular member
    await supabase
      .from('group_authorizations')
      .delete()
      .eq('chat_id', GROUP_A)
      .eq('sender_id', REGULAR_MEMBER_LID);

    // 4. Deterministic Gateway (src/routes/webhook.js)
    console.log('4. Testing Deterministic Gateway...');
    const norm = normalizeWahaMessage({
      id: 'm1',
      from: GROUP_A,
      participant: REGULAR_MEMBER_LID,
      body: 'Isn’t GET 206 due Friday?',
      _data: {
        pushName: 'Tunde',
        key: { participantAlt: REGULAR_MEMBER_CUS },
        contextInfo: { stanzaId: 'parent_msg_1' }
      }
    });
    assert.equal(norm.senderId, REGULAR_MEMBER_LID);
    assert.equal(norm.senderAltId, REGULAR_MEMBER_CUS);
    assert.equal(norm.replyToMessageId, 'parent_msg_1');
    assert.equal(norm.isGroup, true);

    // Self message ignored
    const selfRes = await webhookRouter.processIncomingWebhook({
      event: 'message',
      payload: { id: 'self_1', from: GROUP_A, fromMe: true, body: 'hi' }
    });
    assert.equal(selfRes.body.status, 'ignored_self_message');

    // Newsletter ignored
    const newsRes = await webhookRouter.processIncomingWebhook({
      event: 'message',
      payload: { id: 'news_1', from: '12345@newsletter', body: 'broadcast' }
    });
    assert.equal(newsRes.body.status, 'ignored_newsletter');

    // Unmonitored group ignored
    const unmonRes = await webhookRouter.processIncomingWebhook({
      event: 'message',
      payload: { id: MSG_IDS[0], from: UNMONITORED_GROUP, sender: ADMIN_2_CUS, body: 'hello' }
    });
    assert.equal(unmonRes.body.status, 'ignored_unmonitored_group');

    // Owner DM routed to orchestrator
    const prevOwner = process.env.USER_PHONE_NUMBER;
    process.env.USER_PHONE_NUMBER = '2349150573885';
    let ownerDmCalled = false;
    assert.equal(
      isAuthorizedUser(
        { from: '55555@lid', _data: { key: { remoteJidAlt: '2349150573885@c.us' } } },
        process.env.USER_PHONE_NUMBER
      ),
      true
    );
    const ownerRes = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: `owner_dm_${RUN_ID}`,
          from: '55555@lid',
          body: 'list deadlines',
          _data: { key: { remoteJidAlt: '2349150573885@c.us' } }
        }
      },
      {
        onOwnerDm: async () => {
          ownerDmCalled = true;
        }
      }
    );
    process.env.USER_PHONE_NUMBER = prevOwner;
    assert.equal(ownerRes.body.status, 'orchestrated');
    assert.equal(ownerDmCalled, true);

    // Monitored group: Regular member -> saved to raw_messages, NO downstream trigger
    let pipelineTriggeredForRegular = false;
    const regGwRes = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: MSG_IDS[1],
          from: GROUP_A,
          participant: REGULAR_MEMBER_LID,
          body: 'GET 206 might be Friday',
          _data: {
            pushName: 'Tunde',
            key: { participantAlt: REGULAR_MEMBER_CUS }
          }
        }
      },
      {
        getGroupParticipantsFn: async () => [],
        onAuthorizedGroupMessage: async () => {
          pipelineTriggeredForRegular = true;
        }
      }
    );
    assert.equal(regGwRes.body.status, 'saved_context_only');
    assert.equal(regGwRes.body.authorized, false);
    assert.equal(pipelineTriggeredForRegular, false);

    const { data: savedReg } = await supabase
      .from('raw_messages')
      .select('id, sender_id, sender_alt_id, sender_is_admin, processing_status')
      .eq('id', MSG_IDS[1])
      .single();
    assert.equal(savedReg.sender_id, REGULAR_MEMBER_LID);
    assert.equal(savedReg.sender_alt_id, REGULAR_MEMBER_CUS);
    assert.equal(savedReg.sender_is_admin, false);
    assert.equal(savedReg.processing_status, 'deferred');

    // Monitored group: Authorized admin (@lid + participantAlt) -> saved AND triggers downstream pipeline
    let pipelineTriggeredForAdmin = false;
    const admGwRes = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: MSG_IDS[2],
          from: GROUP_A,
          participant: ADMIN_2_LID,
          body: 'GET 206 lab report is due Friday 5pm',
          _data: {
            pushName: 'Wisdom',
            key: { participantAlt: ADMIN_2_CUS }
          }
        }
      },
      {
        onAuthorizedGroupMessage: async () => {
          pipelineTriggeredForAdmin = true;
        }
      }
    );
    assert.equal(admGwRes.body.status, 'saved');
    assert.equal(admGwRes.body.authorized, true);
    assert.equal(pipelineTriggeredForAdmin, true);

    const { data: savedAdm } = await supabase
      .from('raw_messages')
      .select('id, sender_id, sender_alt_id, sender_is_admin, processing_status')
      .eq('id', MSG_IDS[2])
      .single();
    assert.equal(savedAdm.sender_id, ADMIN_2_LID);
    assert.equal(savedAdm.sender_alt_id, ADMIN_2_CUS);
    assert.equal(savedAdm.sender_is_admin, true);
    assert.equal(savedAdm.processing_status, 'pending');

    // Duplicate messageId ignored
    const dupRes = await webhookRouter.processIncomingWebhook({
      event: 'message',
      payload: { id: MSG_IDS[2], from: GROUP_A, participant: ADMIN_2_LID, body: 'dup' }
    });
    assert.equal(dupRes.body.status, 'ignored_duplicate');

    console.log('[Test] ALL PHASE 2 TESTS PASSED!');
  } finally {
    await cleanup();
    console.log('[Test] Cleaned up test rows.');
  }
}

run().catch(err => {
  console.error('[Test] FAILED:', err);
  process.exit(1);
});
