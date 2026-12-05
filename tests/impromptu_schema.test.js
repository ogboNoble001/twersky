require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const supabase = require('../src/db/client');

test('public.alert_recipients table exists and is queryable', async () => {
  const { data, error } = await supabase
    .from('alert_recipients')
    .select('id')
    .limit(1);

  assert.equal(error, null, `alert_recipients query failed: ${error?.message}`);
  assert.ok(Array.isArray(data), 'alert_recipients select must return an array');
});

test('public.impromptu_sessions table exists and is queryable', async () => {
  const { data, error } = await supabase
    .from('impromptu_sessions')
    .select('id')
    .limit(1);

  assert.equal(error, null, `impromptu_sessions query failed: ${error?.message}`);
  assert.ok(Array.isArray(data), 'impromptu_sessions select must return an array');
});
