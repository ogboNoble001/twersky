require('dotenv').config();
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');
const { tools } = require('../src/services/agentTools');
const { orchestrateUserCommand } = require('../src/services/agentOrchestrator');

async function run() {
  console.log('[Test] Starting query_context awareness tests...');

  // 1. Verify query_context({ group_name: 'OFFICIAL COMPUTER ENGINEERING 300LVL' }) returns recent_group_messages cleanly
  const qcRes = await tools.query_context({ group_name: 'OFFICIAL COMPUTER ENGINEERING 300LVL' });
  assert.ok(Array.isArray(qcRes.recent_group_messages), 'recent_group_messages must be an array');
  assert.ok(Array.isArray(qcRes.deadlines), 'deadlines must be an array');
  assert.ok(Array.isArray(qcRes.timetable), 'timetable must be an array');
  console.log(`[Test] query_context returned ${qcRes.recent_group_messages.length} recent message(s).`);

  // 2. Verify step1Prompt includes full query_context & all 5 owner helpers, and orchestrateUserCommand executes query_context
  const { data: prefRow } = await supabase
    .from('monitored_chats')
    .select('name')
    .eq('chat_id', 'user_preferences')
    .maybeSingle();
  const origPrefName = prefRow?.name;

  try {
    let capturedStep1Prompt = '';
    let llmCalls = 0;
    const replies = [];

    const res = await orchestrateUserCommand(
      { from: '2348000000999@c.us', body: 'summarize the last 5 messages in OFFICIAL COMPUTER ENGINEERING 300LVL' },
      {
        getChatMessagesFn: async () => [],
        getWhatsAppGroupsFn: async () => [],
        sendTextMessageFn: async (to, text) => replies.push({ to, text }),
        callLLMFn: async (_sys, userPrompt) => {
          llmCalls += 1;
          if (llmCalls === 1) {
            capturedStep1Prompt = userPrompt;
            return {
              thought: 'User asked to summarize recent messages in OFFICIAL COMPUTER ENGINEERING 300LVL; call query_context.',
              tool_calls: [
                {
                  name: 'query_context',
                  args: { group_name: 'OFFICIAL COMPUTER ENGINEERING 300LVL' }
                }
              ]
            };
          }
          return { response: 'Here are the recent messages from OFFICIAL COMPUTER ENGINEERING 300LVL.' };
        }
      }
    );

    // Check prompt includes all 5 owner helper schemas & query_context instruction
    for (const helperName of [
      'query_context({ group_name, course_code, person_name })',
      'save_contact({ phone_number, display_name, role, trusted_for_class_changes })',
      'delete_contact({ display_name, phone_number })',
      'update_user_preference({ user_name, formatting_style, use_name })',
      'update_class_status({ course_code, is_cancelled })'
    ]) {
      assert.ok(capturedStep1Prompt.includes(helperName), `step1Prompt must include ${helperName}`);
    }
    assert.ok(
      capturedStep1Prompt.includes('MUST call when the user asks to check, read, or summarize recent/last N messages'),
      'step1Prompt must include explicit query_context trigger rule'
    );

    // Check executionResults ran query_context and returned recent_group_messages
    assert.equal(res.executionResults.length, 1);
    assert.equal(res.executionResults[0].tool, 'query_context');
    assert.ok(Array.isArray(res.executionResults[0].result.recent_group_messages));
    assert.equal(replies.length, 1);

    console.log('[Test] ALL QUERY_CONTEXT AWARENESS TESTS PASSED!');
  } finally {
    if (origPrefName !== undefined) {
      await supabase.from('monitored_chats').update({ name: origPrefName }).eq('chat_id', 'user_preferences');
    }
  }
}

run().catch(err => {
  console.error('[Test] FAILED:', err);
  process.exit(1);
});
