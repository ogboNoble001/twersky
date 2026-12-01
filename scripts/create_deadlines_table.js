require('dotenv').config();
const supabase = require('../src/db/client');

const sql = `
CREATE TABLE IF NOT EXISTS deadlines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_code TEXT,
  title TEXT,
  details TEXT,
  deadline_text TEXT,
  deadline_timestamp TIMESTAMPTZ,
  source_quote TEXT,
  source_group TEXT,
  sender_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  interval_minutes INTEGER NOT NULL DEFAULT 720,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
  last_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deadlines_status ON deadlines(status);
CREATE INDEX IF NOT EXISTS idx_deadlines_next_run ON deadlines(next_run_at);
CREATE INDEX IF NOT EXISTS idx_deadlines_course ON deadlines(course_code);
`;

async function run() {
  const { data, error } = await supabase.rpc('exec_sql', { sql });
  if (error) {
    console.error('RPC failed, trying raw query approach:', error.message);
    // Supabase JS client does not expose raw SQL — we insert a dummy row to verify table existence
    const { data: test, error: testError } = await supabase.from('deadlines').select('id').limit(1);
    if (testError && testError.message.includes('does not exist')) {
      console.error('Table does not exist. Must be created via Supabase SQL editor.');
      console.log('\n--- COPY THIS INTO THE SUPABASE SQL EDITOR ---\n');
      console.log(sql);
      console.log('\n--- END SQL ---\n');
    } else {
      console.log('Table already exists or is accessible:', test);
    }
  } else {
    console.log('Table created successfully:', data);
  }
}

run().catch(console.error);
