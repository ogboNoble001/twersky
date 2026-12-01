require('dotenv').config();
const { tools } = require('../src/services/agentTools');
const { extractAssignmentFromMessage } = require('../src/services/llm');
const { verifyQuoteInMessage } = require('../src/utils/helpers');
const supabase = require('../src/db/client');
const axios = require('axios');

async function runTestSuite() {
  console.log('====================================================');
  console.log('   TWERSKY UNIFIED DEADLINES VERIFICATION TEST SUITE');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, testName, details = '') {
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName} - ${details}`);
      failed++;
    }
  }

  // ----------------------------------------------------
  // TEST SUITE 1: Unified save_deadline Date Parsing
  // ----------------------------------------------------
  console.log('--- SUITE 1: Unified save_deadline Date Parsing ---');

  const now = new Date();

  // Test 1.1: "tomorrow" / "tomorrow morning"
  const tomorrowRes = await tools.save_deadline({
    course_code: 'TEST101',
    title: 'test tomorrow parsing',
    deadline_text: 'tomorrow morning'
  });
  const tDate = new Date(tomorrowRes.deadline.next_run_at);
  const expectedTomorrow = new Date(now);
  expectedTomorrow.setDate(expectedTomorrow.getDate() + 1);
  assert(
    tDate.getDate() === expectedTomorrow.getDate() && tDate.getHours() === 8,
    'Natural Date: "tomorrow morning" targets tomorrow at 8:00 AM',
    `Got ${tDate.toISOString()}`
  );

  // Test 1.2: "in the next two days"
  const twoDaysRes = await tools.save_deadline({
    course_code: 'TEST102',
    title: 'test two days parsing',
    deadline_text: 'in the next two days'
  });
  const twoDaysDate = new Date(twoDaysRes.deadline.next_run_at);
  const expectedTwoDays = new Date(now);
  expectedTwoDays.setDate(expectedTwoDays.getDate() + 2);
  assert(
    twoDaysDate.getDate() === expectedTwoDays.getDate() && twoDaysDate.getHours() === 9,
    'Natural Date: "in the next two days" targets 2 days out at 9:00 AM',
    `Got ${twoDaysDate.toISOString()}`
  );

  // Test 1.3: "in four months time"
  const fourMonthsRes = await tools.save_deadline({
    course_code: 'TEST103',
    title: 'test four months parsing',
    deadline_text: 'in four months time'
  });
  const fourMonthsDate = new Date(fourMonthsRes.deadline.next_run_at);
  const expectedMonth = (now.getMonth() + 4) % 12;
  assert(
    fourMonthsDate.getMonth() === expectedMonth && fourMonthsDate.getHours() === 9,
    'Natural Date: "in four months time" targets +4 months at 9:00 AM',
    `Got ${fourMonthsDate.toISOString()}`
  );

  // Test 1.4: "next two weeks"
  const twoWeeksRes = await tools.save_deadline({
    course_code: 'TEST104',
    title: 'test two weeks parsing',
    deadline_text: 'next two weeks'
  });
  const twoWeeksDate = new Date(twoWeeksRes.deadline.next_run_at);
  const expectedTwoWeeks = new Date(now);
  expectedTwoWeeks.setDate(expectedTwoWeeks.getDate() + 14);
  assert(
    twoWeeksDate.getDate() === expectedTwoWeeks.getDate(),
    'Natural Date: "next two weeks" targets +14 days',
    `Got ${twoWeeksDate.toISOString()}`
  );

  // Test 1.5: Direct ISO target_timestamp anchoring
  const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const isoRes = await tools.save_deadline({
    course_code: 'TEST105',
    title: 'test iso timestamp anchoring',
    target_timestamp: tomorrowIso
  });
  const isoDate = new Date(isoRes.deadline.next_run_at);
  const expectedIsoDate = new Date(tomorrowIso);
  assert(
    isoRes.success === true && isoDate.getTime() === expectedIsoDate.getTime(),
    'Semantic Date: Direct ISO target_timestamp sets exact timestamp without regex',
    JSON.stringify(isoRes)
  );

  // ----------------------------------------------------
  // TEST SUITE 2: Unified Schema & Status Transitions
  // ----------------------------------------------------
  console.log('\n--- SUITE 2: Unified Schema & Status Transitions ---');

  // Test 2.1: save_deadline creates complete row in single deadlines table
  const fullDeadlineRes = await tools.save_deadline({
    course_code: 'TEST201',
    title: 'Complete Lab Report',
    details: 'Submit at Department Office',
    deadline_text: 'Friday 2pm',
    source_quote: 'Lab report submission is Friday 2pm',
    source_group: 'OFFICIAL COMPUTER ENGINEERING 300LVL',
    sender_name: 'Wisdom (Course Rep)'
  });

  assert(
    fullDeadlineRes.success === true &&
    fullDeadlineRes.deadline.course_code === 'TEST201' &&
    fullDeadlineRes.deadline.status === 'active' &&
    Boolean(fullDeadlineRes.deadline.next_run_at),
    'Unified Table: save_deadline stores course, title, details, and reminder schedule in 1 row',
    JSON.stringify(fullDeadlineRes)
  );

  // Test 2.2: mark_done updates status to 'done'
  const doneRes = await tools.mark_done({ course_code: 'TEST201' });
  const { data: checkDone } = await supabase
    .from('deadlines')
    .select('status')
    .eq('id', fullDeadlineRes.deadline.id)
    .single();

  assert(
    doneRes.success === true && checkDone.status === 'done',
    'Mark Done: Successfully transitions deadline status to "done"',
    `Status is ${checkDone?.status}`
  );

  // Test 2.3: stop_deadline pauses active deadline reminders
  const stopTest = await tools.save_deadline({
    course_code: 'TEST202',
    title: 'Assignment to Stop',
    deadline_text: 'tomorrow'
  });
  const stopRes = await tools.stop_deadline({ course_code: 'TEST202' });
  const { data: checkStopped } = await supabase
    .from('deadlines')
    .select('status')
    .eq('id', stopTest.deadline.id)
    .single();

  assert(
    stopRes.success === true && checkStopped.status === 'stopped',
    'Stop Deadline: Successfully transitions deadline status to "stopped"',
    `Status is ${checkStopped?.status}`
  );

  // Test 2.4: dismiss_deadline marks pending deadline as dismissed
  const pendingTest = await tools.save_deadline({
    course_code: 'TEST203',
    title: 'Pending Announcement',
    status: 'pending'
  });
  const dismissRes = await tools.dismiss_deadline({ course_code: 'TEST203' });
  const { data: checkDismissed } = await supabase
    .from('deadlines')
    .select('status')
    .eq('id', pendingTest.deadline.id)
    .single();

  assert(
    dismissRes.success === true && checkDismissed.status === 'dismissed',
    'Dismiss Deadline: Successfully dismisses pending deadline to stop nudges',
    `Status is ${checkDismissed?.status}`
  );

  // Test 2.5: remove_deadline removes row completely
  const removeRes = await tools.remove_deadline({ course_code: 'TEST203' });
  const { data: checkDeleted } = await supabase
    .from('deadlines')
    .select('id')
    .eq('id', pendingTest.deadline.id);

  assert(
    removeRes.success === true && checkDeleted.length === 0,
    'Remove Deadline: Successfully deletes row from deadlines table'
  );

  // ----------------------------------------------------
  // TEST SUITE 3: Group Name Auto-Resolution
  // ----------------------------------------------------
  console.log('\n--- SUITE 3: Group Name Auto-Resolution ---');

  // Test 3.1: Known group name matches real group ID
  const knownGroupRes = await tools.configure_group({ name: 'Testing_meez' });
  assert(
    knownGroupRes.success === true && knownGroupRes.group.chat_id.endsWith('@g.us'),
    'Group Resolver: Correctly resolves "Testing_meez" to real WhatsApp group ID',
    JSON.stringify(knownGroupRes)
  );

  // Test 3.2: Official class group matches
  const officialGroupRes = await tools.configure_group({ name: 'OFFICIAL COMPUTER ENGINEERING 300LVL' });
  assert(
    officialGroupRes.success === true && officialGroupRes.group.chat_id === '120363427954073209@g.us',
    'Group Resolver: Correctly matches "OFFICIAL COMPUTER ENGINEERING 300LVL" to 120363427954073209@g.us',
    JSON.stringify(officialGroupRes)
  );

  // Test 3.3: Bogus group name returns honest error without hallucinating
  const bogusGroupRes = await tools.configure_group({ name: 'NonExistentGhostGroup999' });
  assert(
    Boolean(bogusGroupRes.error),
    'Group Resolver: Returns honest error when group name does not exist in live groups',
    JSON.stringify(bogusGroupRes)
  );

  // Test 3.4: Direct semantic chat_id selection from available groups
  const directChatIdRes = await tools.configure_group({
    chat_id: '120363427491645104@g.us',
    name: 'Testing_meez'
  });
  assert(
    directChatIdRes.success === true && directChatIdRes.group.chat_id === '120363427491645104@g.us',
    'Semantic Group: Direct chat_id selection resolves cleanly',
    JSON.stringify(directChatIdRes)
  );

  // ----------------------------------------------------
  // TEST SUITE 4: Preferences (No Name-Calling)
  // ----------------------------------------------------
  console.log('\n--- SUITE 4: User Preferences (No Name-Calling) ---');

  const { data: prefRow } = await supabase
    .from('monitored_chats')
    .select('name')
    .eq('chat_id', 'user_preferences')
    .single();

  let prefs = {};
  try { prefs = JSON.parse(prefRow.name); } catch(e) {}

  assert(
    prefs.use_name === false,
    'Preferences: use_name is explicitly set to false in database',
    JSON.stringify(prefs)
  );

  // ----------------------------------------------------
  // TEST SUITE 5: Render Endpoints & Keep-Alive
  // ----------------------------------------------------
  console.log('\n--- SUITE 5: Render Health & Keep-Alive Endpoints ---');

  try {
    const backendHealth = await axios.get('https://twersky-backend.onrender.com/health', { timeout: 15000 });
    assert(
      backendHealth.status === 200 && backendHealth.data.status === 'ok',
      'Render Endpoint: Backend /health responds 200 OK',
      `Status ${backendHealth.status}`
    );
  } catch (err) {
    assert(false, 'Render Endpoint: Backend /health responds 200 OK', err.message);
  }

  try {
    const wahaPing = await axios.get('https://twersky-waha.onrender.com/ping', { timeout: 15000 });
    assert(
      wahaPing.status === 200,
      'Render Endpoint: WAHA /ping responds 200 OK',
      `Status ${wahaPing.status}`
    );
  } catch (err) {
    assert(false, 'Render Endpoint: WAHA /ping responds 200 OK', err.message);
  }

  // ----------------------------------------------------
  // TEST SUITE 6: Proactive Alert Pipeline Gate Checks
  // ----------------------------------------------------
  console.log('\n--- SUITE 6: Proactive Alert Pipeline Gate Checks ---');

  // Test 6.1: Casual Chatter produces null (zero spam)
  const casualResult = await extractAssignmentFromMessage('lol who is coming to the cafeteria right now?');
  assert(
    casualResult === null,
    'Zero Spam Gate: Casual chatter is completely ignored (returns null)',
    JSON.stringify(casualResult)
  );

  // Test 6.2: Academic Announcement produces verified extraction
  const academicResult = await extractAssignmentFromMessage(
    'GET 301 report submission has been fixed for Friday morning at 9:00 AM'
  );
  assert(
    academicResult !== null && academicResult.is_important === true && academicResult.course_code === 'GET 301',
    'Proactive Alert Gate: Academic announcement correctly flagged as important with course code',
    JSON.stringify(academicResult)
  );

  // Test 6.3: Verbatim quote verification prevents hallucinated quotes
  const quoteCheckPass = verifyQuoteInMessage(
    'GET 301 report submission has been fixed for Friday morning at 9:00 AM',
    'report submission has been fixed'
  );
  const quoteCheckFail = verifyQuoteInMessage(
    'GET 301 report submission has been fixed for Friday morning at 9:00 AM',
    'submission is on Monday at 2:00 PM'
  );
  assert(
    quoteCheckPass === true && quoteCheckFail === false,
    'Quote Verification: Verbatim quotes succeed, hallucinated quotes rejected'
  );

  // ----------------------------------------------------
  // TEST SUITE 7: Auto-Tracking Configuration
  // ----------------------------------------------------
  console.log('\n--- SUITE 7: Auto-Tracking Configuration ---');

  const autoTrackRes = await tools.configure_group_auto_track({
    chat_id: '120363427954073209@g.us',
    auto_track: true
  });
  assert(
    autoTrackRes.success === true && autoTrackRes.auto_track === true,
    'Auto-Track Config: Successfully configures auto-tracking for group'
  );

  // ----------------------------------------------------
  // Cleanup Test Data
  // ----------------------------------------------------
  console.log('\n--- Cleaning up test artifacts from database ---');
  await supabase.from('deadlines').delete().ilike('course_code', 'TEST%');

  console.log('\n====================================================');
  console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================\n');
}

runTestSuite().catch(console.error);
