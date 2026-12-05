const assert = require('assert');
require('dotenv').config();

const deadlinesTool = require('../src/tools/deadlines');
const contextRelevance = require('../src/services/contextRelevance');
const { formatLagosTime, orchestrateUserCommand } = require('../src/services/agentOrchestrator');

async function runTests() {
  console.log('=== Running Targeted Verification Tests ===');

  // 1. Timezone conversion check (07:00 UTC -> 8:00 AM WAT, 08:00 UTC -> 9:00 AM WAT)
  const lagos8am = formatLagosTime('2026-12-05T07:00:00+00:00');
  const lagos9am = formatLagosTime('2026-12-05T08:00:00+00:00');
  assert(lagos8am && lagos8am.includes('8:00 AM'), `Expected 8:00 AM WAT, got: ${lagos8am}`);
  assert(lagos9am && lagos9am.includes('9:00 AM'), `Expected 9:00 AM WAT, got: ${lagos9am}`);
  console.log('PASS: formatLagosTime converts UTC to Africa/Lagos (+01:00) accurately.');

  // 2. Filtering rules injection in contextRelevance.checkRelevance
  let capturedUserPromptEnabled = '';
  await contextRelevance.checkRelevance(
    'CPE 301 9:30-10:30 Hall of mercy Confirmed',
    { recent_messages: [], unresolved_items: [] },
    {
      filteringRules: {
        ignore_routine_class_schedules: true,
        custom_rules: ['Ignore random motivational quotes']
      },
      callLLMFn: async (_sysPrompt, userPrompt) => {
        capturedUserPromptEnabled = userPrompt;
        return { is_relevant: false, category: 'chatter', reason: 'Routine class schedule', references_unresolved_ids: [] };
      }
    }
  );
  const parsedEnabled = JSON.parse(capturedUserPromptEnabled);
  assert.strictEqual(
    parsedEnabled.owner_filtering_rules.ignore_routine_class_schedules,
    true,
    'Expected owner_filtering_rules.ignore_routine_class_schedules=true in userPrompt'
  );
  assert(
    parsedEnabled.owner_filtering_rules.custom_rules.includes('Ignore random motivational quotes'),
    'Expected custom_rules in owner_filtering_rules'
  );

  let capturedUserPromptDisabled = '';
  await contextRelevance.checkRelevance(
    'CPE 301 9:30-10:30 Hall of mercy Confirmed',
    { recent_messages: [], unresolved_items: [] },
    {
      filteringRules: { ignore_routine_class_schedules: false, custom_rules: [] },
      callLLMFn: async (_sysPrompt, userPrompt) => {
        capturedUserPromptDisabled = userPrompt;
        return { is_relevant: true, category: 'class_change', reason: 'Filter off', references_unresolved_ids: [] };
      }
    }
  );
  const parsedDisabled = JSON.parse(capturedUserPromptDisabled);
  assert.strictEqual(
    parsedDisabled.owner_filtering_rules.ignore_routine_class_schedules,
    false,
    'Expected owner_filtering_rules.ignore_routine_class_schedules=false in userPrompt'
  );
  console.log('PASS: contextRelevance injects owner_filtering_rules & custom_rules dynamically.');

  // 3. Step 2 Honest Guard when a tool fails (missing action)
  let capturedStep2Prompt = '';
  let callCount = 0;
  await orchestrateUserCommand(
    { from: '2349150573885@c.us', body: 'update my reminder' },
    {
      callLLMFn: async (_sys, userPrompt) => {
        callCount += 1;
        if (callCount === 1) {
          return { thought: 'missing action test', tool_calls: [{ name: 'reminders', args: {} }] };
        }
        capturedStep2Prompt = userPrompt;
        return { response: 'The reminder update failed because action was not specified.' };
      },
      sendTextMessageFn: async () => {},
      getChatMessagesFn: async () => [],
      getWhatsAppGroupsFn: async () => []
    }
  );
  assert(
    capturedStep2Prompt.includes('ALERT: 1 tool call(s) FAILED'),
    'Expected Step 2 prompt to include failed-tool guard alert'
  );
  console.log('PASS: orchestrateUserCommand injects failure guard when a tool call errors.');

  // 4. Live Supabase bulk delete (delete_deadlines with exclude_ids) + clean teardown
  const d1 = await deadlinesTool.create_deadline({ title: 'TEST_BULK_KEEP', course_code: 'TST 101' });
  const d2 = await deadlinesTool.create_deadline({ title: 'TEST_BULK_DEL', course_code: 'TST 102' });
  assert(d1.success && d2.success, 'Failed to seed test deadlines');

  try {
    const bulkRes = await deadlinesTool.delete_deadlines({
      ids: [d1.deadline.id, d2.deadline.id],
      exclude_ids: [d1.deadline.id]
    });
    assert(bulkRes.success && bulkRes.deleted_count === 1, `Expected 1 deleted, got: ${JSON.stringify(bulkRes)}`);
    assert(bulkRes.deleted[0].id === d2.deadline.id, 'Expected d2 to be deleted while d1 was excluded');

    const checkKeep = await deadlinesTool.get_deadline({ id: d1.deadline.id });
    assert(checkKeep.success, 'Expected excluded deadline d1 to still exist');
    console.log('PASS: deadlines.delete_deadlines({ ids, exclude_ids }) works with clean exclusion.');
  } finally {
    await deadlinesTool.delete_deadlines({ ids: [d1.deadline.id, d2.deadline.id] });
  }

  console.log('ALL TARGETED TESTS PASSED!');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
