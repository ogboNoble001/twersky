require('dotenv').config();
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const { loadToolSkills } = require('../src/services/skillLoader');
const conversationState = require('../src/services/conversationState');
const contextRelevance = require('../src/services/contextRelevance');
const monitoredSources = require('../src/tools/monitoredSources');
const webhookRouter = require('../src/routes/webhook');

const RUN_ID = Date.now();
const GROUP_ID = `test_phase4_grp_${RUN_ID}@g.us`;
const ADMIN_LID = `404040404040@lid`;
const ADMIN_CUS = `2348000000401@c.us`;
const MEMBER_LID = `505050505050@lid`;
const MEMBER_CUS = `2348000000402@c.us`;

const MSG_1 = `p4_msg1_${RUN_ID}`;
const MSG_2 = `p4_msg2_${RUN_ID}`;
const MSG_3 = `p4_msg3_${RUN_ID}`;

async function cleanup() {
  await supabase.from('reminders').delete().eq('source_chat_id', GROUP_ID);
  const { data: dls } = await supabase.from('deadlines').select('id').eq('source_chat_id', GROUP_ID);
  if (dls && dls.length > 0) {
    const ids = dls.map(d => d.id);
    await supabase.from('reminders').delete().in('deadline_id', ids);
    await supabase.from('deadlines').delete().in('id', ids);
  }
  await supabase.from('conversation_state').delete().eq('chat_id', GROUP_ID);
  await supabase.from('raw_messages').delete().eq('chat_id', GROUP_ID);
  await supabase.from('group_authorizations').delete().eq('chat_id', GROUP_ID);
  await supabase.from('monitored_chats').delete().eq('chat_id', GROUP_ID);
}

async function run() {
  console.log(`[Test] Starting Phase 4 E2E Orchestrator tests (RUN_ID=${RUN_ID})...`);

  try {
    // 1. Verify loadToolSkills() loads all 4 SKILL.md files
    console.log('1. Testing skillLoader...');
    const loaded = loadToolSkills();
    assert.equal(loaded.skills.length, 4);
    assert.ok(loaded.byName.monitored_sources);
    assert.ok(loaded.byName.admin_authorization);
    assert.ok(loaded.byName.deadlines);
    assert.ok(loaded.byName.reminders);
    assert.ok(loaded.promptBlock.includes('monitored_sources'));
    assert.ok(loaded.promptBlock.includes('deadlines'));

    // Setup monitored group with seeded admin
    const addRes = await monitoredSources.add_source({
      chat_id: GROUP_ID,
      name: `300LVL Test Group (${RUN_ID})`,
      auto_track: true,
      getGroupInfoFn: async () => ({
        id: GROUP_ID,
        subject: `300LVL Test Group (${RUN_ID})`,
        participants: [
          { id: ADMIN_LID, pn: ADMIN_CUS, isAdmin: true, pushName: 'Wisdom' },
          { id: MEMBER_LID, pn: MEMBER_CUS, isAdmin: false, pushName: 'Tunde' }
        ]
      })
    });
    assert.equal(addRes.success, true, addRes.error);

    // 2. Verify conversationState Option C persistence & version increment
    console.log('2. Testing conversationState Option C persistence...');
    const initState = await conversationState.getState(GROUP_ID);
    assert.equal(initState.version, 1);

    // 3. Multi-turn GET 206 / GET 102 / GET 210 scenario
    console.log('3. Testing 3-turn GET 206 / GET 102 / GET 210 scenario...');
    const examDue = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString();
    const fridayDue = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const sentAlerts = [];

    // --- TURN 1: Admin posts GET 206 exam (clear) + GET 102 manual (vague) + GET 210 manual (no date) ---
    const turn1Body =
      'GET 206 exam is Monday 9am. Also GET 102 manual is next week and GET 210 manual will be announced later.';
    let turn1HookArgs = null;

    const gw1 = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: MSG_1,
          from: GROUP_ID,
          participant: ADMIN_LID,
          body: turn1Body,
          timestamp: Math.floor(Date.now() / 1000),
          _data: { pushName: 'Wisdom', key: { participantAlt: ADMIN_CUS } }
        }
      },
      {
        onAuthorizedGroupMessage: async args => {
          turn1HookArgs = args;
        }
      }
    );
    assert.equal(gw1.body.status, 'saved');
    assert.equal(gw1.body.authorized, true);
    assert.ok(turn1HookArgs);

    const turn1MockLLM = async (sysPrompt, userPrompt) => {
      assert.ok(sysPrompt.includes('deadlines'), 'System prompt must include loaded SKILL.md');
      if (sysPrompt.includes('relevance classifier')) {
        return { is_relevant: true, category: 'deadline', reason: 'Academic exam and manuals', references_unresolved_ids: [] };
      }
      return {
        thought: 'GET 206 exam is clear; GET 102 and GET 210 are vague/undated (Option C hold).',
        tool_calls: [
          {
            name: 'deadlines',
            args: {
              action: 'create',
              title: 'GET 206 Exam',
              course_code: 'GET 206',
              type: 'exam',
              due_at: examDue,
              date_text: 'Monday 9am',
              source_quote: 'GET 206 exam is Monday 9am'
            }
          }
        ],
        unresolved_to_add: [
          {
            ambiguity_type: 'ambiguous_date',
            reason: 'GET 102 manual says "next week" without exact day',
            proposed_patch: { course_code: 'GET 102', type: 'other', title: 'GET 102 Manual' },
            raw_text: 'GET 102 manual is next week'
          },
          {
            ambiguity_type: 'ambiguous_date',
            reason: 'GET 210 manual has no date stated',
            proposed_patch: { course_code: 'GET 210', type: 'other', title: 'GET 210 Manual' },
            raw_text: 'GET 210 manual will be announced later'
          }
        ],
        resolved_item_ids: [],
        facts_to_record: [{ course_code: 'GET 206', type: 'exam', summary: 'GET 206 exam Monday 9am' }],
        owner_alert: null
      };
    };

    const res1 = await webhookRouter.runAuthorizedGroupPipeline(turn1HookArgs, {
      callLLMFn: turn1MockLLM,
      sendTextMessageFn: async (to, text) => sentAlerts.push({ to, text })
    });
    assert.equal(res1.outcome, 'applied');

    const stateAfterT1 = await conversationState.getState(GROUP_ID);
    const unresolvedT1 = stateAfterT1.unresolved_items.filter(i => i.status === 'unresolved');
    assert.equal(unresolvedT1.length, 2, 'GET 102 and GET 210 must be held unresolved');

    // --- TURN 2: Regular member replies with context (saved to raw_messages + rolling_history, NO deadline mutation) ---
    let turn2PipelineCalled = false;
    const gw2 = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: MSG_2,
          from: GROUP_ID,
          participant: MEMBER_LID,
          body: 'GET 102 manual is Friday 5pm, and GET 210 manual has no date yet.',
          timestamp: Math.floor(Date.now() / 1000) + 1,
          _data: {
            pushName: 'Tunde',
            key: { participantAlt: MEMBER_CUS },
            contextInfo: { stanzaId: MSG_1 }
          }
        }
      },
      {
        getGroupParticipantsFn: async () => [],
        onAuthorizedGroupMessage: async () => {
          turn2PipelineCalled = true;
        }
      }
    );
    assert.equal(gw2.body.status, 'saved_context_only');
    assert.equal(gw2.body.authorized, false);
    assert.equal(turn2PipelineCalled, false);

    const winBeforeT3 = await contextRelevance.buildContextWindow(GROUP_ID);
    assert.ok(winBeforeT3.recent_messages.some(m => m.id === MSG_2), 'Regular member message must be in context window');

    // --- TURN 3: Admin confirms GET 102 (Friday) & GET 210 (no date -> no invented reminder) ---
    const turn3Body = 'Yes, GET 102 manual is due Friday 5pm. GET 210 manual has no date yet.';
    let turn3HookArgs = null;

    const gw3 = await webhookRouter.processIncomingWebhook(
      {
        event: 'message',
        payload: {
          id: MSG_3,
          from: GROUP_ID,
          participant: ADMIN_LID,
          body: turn3Body,
          timestamp: Math.floor(Date.now() / 1000) + 2,
          _data: {
            pushName: 'Wisdom',
            key: { participantAlt: ADMIN_CUS },
            contextInfo: { stanzaId: MSG_2 }
          }
        }
      },
      {
        onAuthorizedGroupMessage: async args => {
          turn3HookArgs = args;
        }
      }
    );
    assert.equal(gw3.body.status, 'saved');
    assert.ok(turn3HookArgs);

    const unresolvedIds = unresolvedT1.map(i => i.item_id);
    const turn3MockLLM = async sysPrompt => {
      if (sysPrompt.includes('relevance classifier')) {
        return {
          is_relevant: true,
          category: 'clarification',
          reason: 'Admin clarifies GET 102 and GET 210',
          references_unresolved_ids: unresolvedIds
        };
      }
      return {
        thought: 'Create flat GET 102 Manual (Friday) and GET 210 Manual (no date) and resolve unresolved items.',
        tool_calls: [
          {
            name: 'deadlines',
            args: {
              action: 'create',
              title: 'GET 102 Manual',
              course_code: 'GET 102',
              type: 'other',
              due_at: fridayDue,
              date_text: 'Friday 5pm',
              source_quote: 'GET 102 manual is due Friday 5pm'
            }
          },
          {
            name: 'deadlines',
            args: {
              action: 'create',
              title: 'GET 210 Manual',
              course_code: 'GET 210',
              type: 'other',
              due_at: null,
              date_text: 'not stated',
              source_quote: 'GET 210 manual has no date yet'
            }
          }
        ],
        unresolved_to_add: [],
        resolved_item_ids: unresolvedIds,
        facts_to_record: [
          { course_code: 'GET 102', type: 'other', summary: 'GET 102 manual due Friday 5pm' },
          { course_code: 'GET 210', type: 'other', summary: 'GET 210 manual has no date yet' }
        ],
        owner_alert: 'Confirmed GET 102 manual for Friday 5pm and recorded GET 210 manual (no date yet).'
      };
    };

    const res3 = await webhookRouter.runAuthorizedGroupPipeline(turn3HookArgs, {
      callLLMFn: turn3MockLLM,
      sendTextMessageFn: async (to, text) => sentAlerts.push({ to, text })
    });
    assert.equal(res3.outcome, 'resolved_pending');

    // Verify final DB state: 3 independent flat deadlines, unresolved cleared, no invented reminder for GET 210
    const { data: finalDeadlines } = await supabase
      .from('deadlines')
      .select('*')
      .eq('source_chat_id', GROUP_ID);

    assert.equal(finalDeadlines.length, 3, 'Should have 3 independent flat deadlines');
    const d206 = finalDeadlines.find(d => d.course_code === 'GET 206');
    const d102 = finalDeadlines.find(d => d.course_code === 'GET 102');
    const d210 = finalDeadlines.find(d => d.course_code === 'GET 210');

    assert.equal(d206.type, 'exam');
    assert.equal(d102.date_text, 'Friday 5pm');
    assert.ok(d102.due_at);
    assert.equal(d210.due_at, null, 'GET 210 must not have an invented due_at');

    const { data: d210Reminders } = await supabase
      .from('reminders')
      .select('*')
      .eq('deadline_id', d210.id);
    assert.equal(d210Reminders.length, 0, 'GET 210 must not have an invented reminder');

    const stateAfterT3 = await conversationState.getState(GROUP_ID);
    const remainingUnresolved = stateAfterT3.unresolved_items.filter(i => i.status === 'unresolved');
    assert.equal(remainingUnresolved.length, 0, 'All unresolved items must be cleared');
    assert.ok(stateAfterT3.message_relationships.some(r => r.relation_type === 'clarifies'));

    // 4. Failed tool call guard: must NOT send false-success owner_alert or mark unresolved_items resolved
    console.log('4. Testing failed tool call error guard...');
    const guardItemId = '11111111-1111-4111-8111-111111111111';
    await conversationState.addUnresolved(GROUP_ID, {
      item_id: guardItemId,
      ambiguity_type: 'ambiguous_target',
      reason: 'Guard test unresolved item',
      raw_text: 'GET test Friday',
      source_message_id: MSG_3,
      sender_id: ADMIN_LID,
      sender_is_admin: true
    });

    const guardAlerts = [];
    const guardRes = await webhookRouter.runAuthorizedGroupPipeline(turn3HookArgs, {
      callLLMFn: async sysPrompt => {
        if (sysPrompt.includes('relevance classifier')) {
          return { is_relevant: true, category: 'clarification', reason: 'test', references_unresolved_ids: [guardItemId] };
        }
        return {
          thought: 'Attempt update with invalid id',
          tool_calls: [
            { name: 'deadlines', args: { action: 'update_deadline', id: guardItemId, course_code: 'GET 102' } }
          ],
          unresolved_to_add: [],
          resolved_item_ids: [guardItemId],
          facts_to_record: [],
          owner_alert: 'False success alert that must NOT be sent!'
        };
      },
      sendTextMessageFn: async (to, text) => guardAlerts.push({ to, text })
    });

    assert.equal(guardRes.outcome, 'error');
    assert.equal(guardRes.failedCalls.length, 1);
    assert.equal(guardAlerts.length, 0, 'Failed tool call must NOT send false-success owner_alert');
    const stateAfterGuard = await conversationState.getState(GROUP_ID);
    const stillUnresolved = stateAfterGuard.unresolved_items.find(i => i.item_id === guardItemId);
    assert.equal(stillUnresolved.status, 'unresolved', 'Failed tool call must NOT mark unresolved_item as resolved');

    console.log('[Test] ALL PHASE 4 E2E TESTS PASSED!');
  } finally {
    await cleanup();
    console.log('[Test] Cleaned up test rows.');
  }
}

run().catch(err => {
  console.error('[Test] FAILED:', err);
  process.exit(1);
});
