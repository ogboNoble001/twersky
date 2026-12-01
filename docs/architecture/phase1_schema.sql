-- ============================================================================
-- Twersky Phase 1 Migration SQL (PostgreSQL / Supabase)
-- Target project: gvhpdikljcyclvbrspiw
-- Idempotent migration: safe to run multiple times against live DB.
-- Preserves all existing rows in raw_messages (29), reminders (8),
-- monitored_chats (3), and contacts (1).
--
-- Product Rules Enforced:
-- 1. Flat deadlines model (NO components/subtask hierarchy).
-- 2. 4 Functional Tools backed by:
--      (1) monitored_chats       -> Monitored Sources
--      (2) group_authorizations  -> Admin Authorization (group-specific, admin default)
--      (3) deadlines             -> Deadlines (standalone flat records)
--      (4) reminders             -> Unified Reminders (linked + standalone + relative offsets)
-- 3. Conversation State subsystem (NOT a 5th tool):
--      conversation_state + raw_messages context columns.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Shared Trigger Function for updated_at
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Monitored Sources (monitored_chats — existing table, 3 rows)
-- ----------------------------------------------------------------------------
ALTER TABLE public.monitored_chats
    ADD COLUMN IF NOT EXISTS chat_type TEXT NOT NULL DEFAULT 'group',
    ADD COLUMN IF NOT EXISTS auto_track BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS admin_auth_mode TEXT NOT NULL DEFAULT 'group_admins_default',
    ADD COLUMN IF NOT EXISTS default_reminder_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_monitored_chats_type' AND conrelid = 'public.monitored_chats'::regclass
    ) THEN
        ALTER TABLE public.monitored_chats
            ADD CONSTRAINT chk_monitored_chats_type
            CHECK (chat_type IN ('group', 'dm', 'preferences'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_monitored_chats_auth_mode' AND conrelid = 'public.monitored_chats'::regclass
    ) THEN
        ALTER TABLE public.monitored_chats
            ADD CONSTRAINT chk_monitored_chats_auth_mode
            CHECK (admin_auth_mode IN ('group_admins_default', 'explicit_only', 'open'));
    END IF;
END $$;

-- Mark existing user_preferences sentinel row as chat_type = 'preferences'
UPDATE public.monitored_chats
SET chat_type = 'preferences'
WHERE chat_id = 'user_preferences' AND chat_type <> 'preferences';

CREATE INDEX IF NOT EXISTS idx_monitored_chats_active
    ON public.monitored_chats (is_active)
    WHERE is_active = TRUE;

DROP TRIGGER IF EXISTS trg_monitored_chats_updated_at ON public.monitored_chats;
CREATE TRIGGER trg_monitored_chats_updated_at
    BEFORE UPDATE ON public.monitored_chats
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Raw Messages (raw_messages — existing table, 29 rows)
--    Regular members' messages are ALWAYS saved here for context.
-- ----------------------------------------------------------------------------
ALTER TABLE public.raw_messages
    ADD COLUMN IF NOT EXISTS sender_alt_id TEXT,
    ADD COLUMN IF NOT EXISTS reply_to_message_id TEXT,
    ADD COLUMN IF NOT EXISTS sender_is_admin BOOLEAN,
    ADD COLUMN IF NOT EXISTS processing_status TEXT NOT NULL DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS raw_payload JSONB;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_raw_messages_processing_status' AND conrelid = 'public.raw_messages'::regclass
    ) THEN
        ALTER TABLE public.raw_messages
            ADD CONSTRAINT chk_raw_messages_processing_status
            CHECK (processing_status IN ('pending', 'processed', 'ignored', 'deferred', 'error'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_raw_messages_chat_ts
    ON public.raw_messages (chat_id, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_raw_messages_reply_to
    ON public.raw_messages (reply_to_message_id)
    WHERE reply_to_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_raw_messages_processing
    ON public.raw_messages (processing_status)
    WHERE processing_status IN ('pending', 'deferred');

CREATE INDEX IF NOT EXISTS idx_raw_messages_sender_alt
    ON public.raw_messages (sender_alt_id)
    WHERE sender_alt_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. Admin Authorization (group_authorizations — NEW table)
--    Group-specific permissions. WhatsApp group admins are authorized by
--    default; explicit overrides allow promoting/revoking specific members.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.group_authorizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chat_id TEXT NOT NULL REFERENCES public.monitored_chats(chat_id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL,                  -- Canonical JID (e.g. 234...@c.us or @lid)
    sender_alt_id TEXT,                       -- Alternate JID (@lid / @c.us) for LID resolution
    sender_name TEXT,
    role TEXT NOT NULL DEFAULT 'member',      -- group_admin | superadmin | authorized_member | member | revoked
    source TEXT NOT NULL DEFAULT 'whatsapp_sync', -- whatsapp_sync | manual_override | owner
    is_authorized BOOLEAN NOT NULL DEFAULT FALSE,
    can_create_deadlines BOOLEAN NOT NULL DEFAULT FALSE,
    can_update_deadlines BOOLEAN NOT NULL DEFAULT FALSE,
    can_configure_reminders BOOLEAN NOT NULL DEFAULT FALSE,
    notes TEXT,
    last_verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_group_auth_chat_sender UNIQUE (chat_id, sender_id),
    CONSTRAINT chk_group_auth_role CHECK (
        role IN ('group_admin', 'superadmin', 'authorized_member', 'member', 'revoked')
    ),
    CONSTRAINT chk_group_auth_source CHECK (
        source IN ('whatsapp_sync', 'manual_override', 'owner')
    )
);

CREATE INDEX IF NOT EXISTS idx_group_auth_chat_authorized
    ON public.group_authorizations (chat_id, is_authorized)
    WHERE is_authorized = TRUE;

CREATE INDEX IF NOT EXISTS idx_group_auth_sender_alt
    ON public.group_authorizations (chat_id, sender_alt_id)
    WHERE sender_alt_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_group_authorizations_updated_at ON public.group_authorizations;
CREATE TRIGGER trg_group_authorizations_updated_at
    BEFORE UPDATE ON public.group_authorizations
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Deadlines (deadlines — existing table, 0 rows)
--    Flat standalone records ONLY. NO components / parent_deadline_id layer.
-- ----------------------------------------------------------------------------
ALTER TABLE public.deadlines
    ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'assignment',
    ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS date_text TEXT,
    ADD COLUMN IF NOT EXISTS source_chat_id TEXT REFERENCES public.monitored_chats(chat_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS source_message_id TEXT REFERENCES public.raw_messages(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS source_sender_id TEXT,
    ADD COLUMN IF NOT EXISTS confidence TEXT NOT NULL DEFAULT 'confirmed',
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_deadlines_type' AND conrelid = 'public.deadlines'::regclass
    ) THEN
        ALTER TABLE public.deadlines
            ADD CONSTRAINT chk_deadlines_type
            CHECK (type IN ('assignment', 'exam', 'test', 'report', 'project', 'presentation', 'lab', 'other'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_deadlines_confidence' AND conrelid = 'public.deadlines'::regclass
    ) THEN
        ALTER TABLE public.deadlines
            ADD CONSTRAINT chk_deadlines_confidence
            CHECK (confidence IN ('confirmed', 'tentative', 'needs_clarification'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_deadlines_status' AND conrelid = 'public.deadlines'::regclass
    ) THEN
        ALTER TABLE public.deadlines
            ADD CONSTRAINT chk_deadlines_status
            CHECK (status IN ('active', 'pending', 'done', 'stopped', 'dismissed', 'cancelled'));
    END IF;
END $$;

-- Keep canonical due_at / date_text in sync with legacy deadline_timestamp / deadline_text
UPDATE public.deadlines
SET due_at = COALESCE(due_at, deadline_timestamp),
    date_text = COALESCE(date_text, deadline_text)
WHERE (due_at IS NULL AND deadline_timestamp IS NOT NULL)
   OR (date_text IS NULL AND deadline_text IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_deadlines_status_due
    ON public.deadlines (status, due_at ASC)
    WHERE status IN ('active', 'pending');

CREATE INDEX IF NOT EXISTS idx_deadlines_course_code
    ON public.deadlines (course_code)
    WHERE course_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deadlines_source_chat
    ON public.deadlines (source_chat_id)
    WHERE source_chat_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deadlines_source_msg
    ON public.deadlines (source_message_id)
    WHERE source_message_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_deadlines_updated_at ON public.deadlines;
CREATE TRIGGER trg_deadlines_updated_at
    BEFORE UPDATE ON public.deadlines
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Unified Reminders (reminders — existing table, 8 legacy rows preserved)
--    Single configurable system: intervals, fixed times, relative offsets
--    (e.g. N days before due_at), stop conditions, and standalone reminders.
-- ----------------------------------------------------------------------------
ALTER TABLE public.reminders
    ADD COLUMN IF NOT EXISTS deadline_id UUID REFERENCES public.deadlines(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS is_standalone BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS schedule_type TEXT NOT NULL DEFAULT 'interval',
    ADD COLUMN IF NOT EXISTS relative_offset_minutes INTEGER,
    ADD COLUMN IF NOT EXISTS fixed_times JSONB,
    ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
    ADD COLUMN IF NOT EXISTS conditions JSONB NOT NULL DEFAULT '{"stop_when_done": true}'::jsonb,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS run_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_runs INTEGER,
    ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS source_chat_id TEXT REFERENCES public.monitored_chats(chat_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS target_chat_id TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_reminders_schedule_type' AND conrelid = 'public.reminders'::regclass
    ) THEN
        ALTER TABLE public.reminders
            ADD CONSTRAINT chk_reminders_schedule_type
            CHECK (schedule_type IN ('interval', 'fixed_times', 'relative_offset', 'one_shot'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_reminders_status' AND conrelid = 'public.reminders'::regclass
    ) THEN
        ALTER TABLE public.reminders
            ADD CONSTRAINT chk_reminders_status
            CHECK (status IN ('active', 'paused', 'stopped', 'completed', 'expired'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_reminders_relative_offset_positive' AND conrelid = 'public.reminders'::regclass
    ) THEN
        ALTER TABLE public.reminders
            ADD CONSTRAINT chk_reminders_relative_offset_positive
            CHECK (relative_offset_minutes IS NULL OR relative_offset_minutes >= 0);
    END IF;
END $$;

-- Idempotent backfill for the 8 existing legacy rows
UPDATE public.reminders
SET
    status = CASE
        WHEN is_done = TRUE THEN 'completed'
        WHEN is_stopped = TRUE THEN 'stopped'
        ELSE 'active'
    END,
    schedule_type = CASE
        WHEN scheduled_times IS NOT NULL THEN 'fixed_times'
        ELSE 'interval'
    END,
    fixed_times = COALESCE(fixed_times, scheduled_times),
    is_standalone = (deadline_id IS NULL)
WHERE fixed_times IS NULL AND scheduled_times IS NOT NULL
   OR status = 'active' AND (is_done = TRUE OR is_stopped = TRUE);

CREATE INDEX IF NOT EXISTS idx_reminders_due_active
    ON public.reminders (next_run_at ASC)
    WHERE status = 'active' AND is_done = FALSE AND is_stopped = FALSE;

CREATE INDEX IF NOT EXISTS idx_reminders_deadline_id
    ON public.reminders (deadline_id)
    WHERE deadline_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reminders_status
    ON public.reminders (status);

DROP TRIGGER IF EXISTS trg_reminders_updated_at ON public.reminders;
CREATE TRIGGER trg_reminders_updated_at
    BEFORE UPDATE ON public.reminders
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Conversation State Subsystem (conversation_state — NEW table, NOT a tool)
--    Tracks rolling message history, extracted facts, Option C unresolved
--    ambiguous items, message relationships, and processing history.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_state (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chat_id TEXT NOT NULL REFERENCES public.monitored_chats(chat_id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL DEFAULT 'default',
    rolling_history JSONB NOT NULL DEFAULT '[]'::jsonb,
    extracted_facts JSONB NOT NULL DEFAULT '[]'::jsonb,
    unresolved_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    message_relationships JSONB NOT NULL DEFAULT '[]'::jsonb,
    processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_message_id TEXT REFERENCES public.raw_messages(id) ON DELETE SET NULL,
    last_processed_at TIMESTAMPTZ,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_conversation_state_chat_scope UNIQUE (chat_id, scope_key)
);

CREATE INDEX IF NOT EXISTS idx_conversation_state_chat
    ON public.conversation_state (chat_id);

CREATE INDEX IF NOT EXISTS idx_conversation_state_unresolved_gin
    ON public.conversation_state USING GIN (unresolved_items jsonb_path_ops);

DROP TRIGGER IF EXISTS trg_conversation_state_updated_at ON public.conversation_state;
CREATE TRIGGER trg_conversation_state_updated_at
    BEFORE UPDATE ON public.conversation_state
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (RLS)
--    Backend uses SUPABASE_SERVICE_KEY (service_role). Enabling RLS with
--    explicit service_role policies satisfies Supabase security checks while
--    blocking unintended anon/authenticated direct access.
-- ----------------------------------------------------------------------------
ALTER TABLE public.monitored_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deadlines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_state ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl TEXT;
    pol TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'monitored_chats',
        'raw_messages',
        'group_authorizations',
        'deadlines',
        'reminders',
        'conversation_state'
    ]
    LOOP
        pol := 'service_role_all_' || tbl;
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'public' AND tablename = tbl AND policyname = pol
        ) THEN
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);',
                pol, tbl
            );
        END IF;
    END LOOP;
END $$;

COMMIT;
