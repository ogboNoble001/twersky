require('dotenv').config();
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const {
  resolveToolCall,
  orchestrateUserCommand,
  orchestrateGroupEvent
} = require('../src/services/agentOrchestrator');

const RUN_ID = Date.now();
const TEST_GROUP = `test_dotted_${RUN_ID}@g.us`;
const TEST_MSG = `test_dotted_msg_${RUN_ID}`;
const createdDeadlineIds = [];

async function cleanup() {
  if (createdDeadlineIds.length > 0) {
    await supabase.from('deadlines').delete().in('id', createdDeadlineIds);
  }
  await supabase.from('conversation_state').delete().eq('chat_id', TEST_GROUP);
  await supabase.from('raw_messages').delete().eq('chat_id', TEST_GROUP);
  await supabase.from('monitored_chats').delete().eq('chat_id', TEST_GROUP);
}

async function run() {
  console.log(`[Test] Starting dotted tool-name tests (RUN_ID=${RUN_ID})...`);

  try {
    // 1. Unit tests for resolveToolCall
    const r1 = resolveToolCall({ name: 'monitored_sources.list_monitored', args: { active_only: true } });
    assert.deepEqual(r1, { toolName: 'monitored_sources', args: { action: 'list_monitored', active_only: true } });

    const r2 = resolveToolCall({ name: 'deadlines.create_deadline', args: { title: 'Test' } });
    assert.deepEqual(r2, { toolName: 'deadlines', args: { action: 'create_deadline', title: 'Test' } });

    const r3 = resolveToolCall({ name: 'deadlines', args: { action: 'list_deadlines' } });
    assert.deepEqual(r3, { toolName: 'deadlines', args: { action: 'list_deadlines' } });

    const r4 = resolveToolCall({ name: 'deadlines.ignored', args: { action: 'get_deadline', id: '123' } });
    assert.deepEqual(r4, { toolName: 'deadlines', args: { action: 'get_deadline', id: '123' } });

    // 2. Dotted tool call in orchestrateUserCommand ("monitored_sources.list_monitored")
    const { data: prefRow } = await supabase
      .from('monitored_chats')
      .select('name')
      .eq('chat_id', 'user_preferences')
      .maybeSingle();
    const origPrefName = prefRow?.name;

    try {
      let dmCallCount = 0;
      const dmReplies = [];
      const dmRes = await orchestrateUserCommand(
        { from: '2348000000999@c.us', body: 'list monitored groups' },
        {
          getChatMessagesFn: async () => [],
          getWhatsAppGroupsFn: async () => [],
          sendTextMessageFn: async (to, text) => dmReplies.push({ to, text }),
          callLLMFn: async () => {
            dmCallCount += 1;
            if (dmCallCount === 1) {
              return {
                thought: 'Call dotted monitored_sources.list_monitored',
                tool_calls: [{ name: 'monitored_sources.list_monitored', args: { active_only: true } }]
              };
            }
            return { response: 'Listed monitored groups.' };
          }
        }
      );

      assert.equal(dmRes.executionResults.length, 1);
      assert.equal(dmRes.executionResults[0].tool, 'monitored_sources');
      assert.equal(dmRes.executionResults[0].args.action, 'list_monitored');
      assert.equal(dmRes.executionResults[0].result.success, true);
      assert.equal(dmReplies.length, 1);
    } finally {
      if (origPrefName !== undefined) {
        await supabase.from('monitored_chats').update({ name: origPrefName }).eq('chat_id', 'user_preferences');
      }
    }

    // 3. Dotted tool call in orchestrateGroupEvent ("deadlines.create_deadline" with quote verification)
    await supabase.from('monitored_chats').insert({
      chat_id: TEST_GROUP,
      name: `Dotted Test Group (${RUN_ID})`,
      chat_type: 'group',
      is_active: true
    });
    await supabase.from('raw_messages').insert({
      id: TEST_MSG,
      chat_id: TEST_GROUP,
      sender_id: '2348000000101@c.us',
      sender_name: 'Wisdom',
      body: 'GET 206 report is due tomorrow',
      timestamp: Math.floor(Date.now() / 1000)
    });

    const grpRes = await orchestrateGroupEvent(
      {
        msg: {
          messageId: TEST_MSG,
          chatId: TEST_GROUP,
          senderId: '2348000000101@c.us',
          senderName: 'Wisdom',
          body: 'GET 206 report is due tomorrow',
          replyToMessageId: null
        },
        monitoredSource: { chat_id: TEST_GROUP, name: `Dotted Test Group (${RUN_ID})`, auto_track: true },
        authResult: { is_authorized: true, role: 'group_admin' },
        contextWindow: { recent_messages: [], unresolved_items: [], extracted_facts: [], rolling_history: [] },
        relevance: { is_relevant: true, category: 'deadline', reason: 'test', references_unresolved_ids: [] }
      },
      {
        sendTextMessageFn: async () => {},
        callLLMFn: async () => ({
          thought: 'Create deadline via dotted tool name',
          tool_calls: [
            {
              name: 'deadlines.create_deadline',
              args: {
                title: `GET 206 Report (${RUN_ID})`,
                course_code: 'GET 206',
                type: 'report',
                date_text: 'tomorrow',
                source_quote: 'GET 206 report is due tomorrow'
              }
            }
          ],
          unresolved_to_add: [],
          resolved_item_ids: [],
          facts_to_record: [],
          owner_alert: null
        })
      }
    );

    assert.equal(grpRes.outcome, 'applied');
    assert.equal(grpRes.failedCalls.length, 0);
    assert.equal(grpRes.executionResults.length, 1);
    assert.equal(grpRes.executionResults[0].tool, 'deadlines');
    assert.equal(grpRes.executionResults[0].result.success, true);
    assert.equal(grpRes.executionResults[0].result.deadline.source_chat_id, TEST_GROUP);
    createdDeadlineIds.push(grpRes.executionResults[0].result.deadline.id);

    console.log('[Test] ALL DOTTED TOOL-NAME TESTS PASSED!');
  } finally {
    await cleanup();
    console.log('[Test] Cleaned up test rows.');
  }
}

run().catch(err => {
  console.error('[Test] FAILED:', err);
  process.exit(1);
});
