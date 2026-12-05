-- ============================================================================
-- Twersky Impromptu Test & Exam Alarm Schema (PostgreSQL / Supabase)
-- Target project: gvhpdikljcyclvbrspiw
-- Idempotent migration: safe to run multiple times against live DB.
-- Consumes: public.deadlines(id) and public.set_updated_at() from phase1_schema.sql
-- Produces: public.alert_recipients, public.impromptu_sessions + RLS policies
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Alert Recipients (alert_recipients)
--    Registered alarm receiver devices and SMS bridge phones.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alert_recipients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    label TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    fcm_token TEXT,
    device_id TEXT,
    role TEXT NOT NULL DEFAULT 'receiver',
    subscribed_types JSONB NOT NULL DEFAULT '["test","exam"]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_alert_recipients_phone_number UNIQUE (phone_number),
    CONSTRAINT chk_alert_recipients_role CHECK (role IN ('receiver', 'sms_bridge'))
);

CREATE INDEX IF NOT EXISTS idx_alert_recipients_active
    ON public.alert_recipients (is_active)
    WHERE is_active = TRUE;

DROP TRIGGER IF EXISTS trg_alert_recipients_updated_at ON public.alert_recipients;
CREATE TRIGGER trg_alert_recipients_updated_at
    BEFORE UPDATE ON public.alert_recipients
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Impromptu Alarm Sessions (impromptu_sessions)
--    Tracks WhatsApp -> FCM Push -> SMS escalation & evasion state per
--    (deadline, recipient).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.impromptu_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    deadline_id UUID NOT NULL REFERENCES public.deadlines(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES public.alert_recipients(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'whatsapp_wait',
    whatsapp_message_id TEXT,
    whatsapp_sent_at TIMESTAMPTZ,
    push_sent_at TIMESTAMPTZ,
    push_acked_at TIMESTAMPTZ,
    sms_sent_at TIMESTAMPTZ,
    snooze_until TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    evasion_count INTEGER NOT NULL DEFAULT 0,
    payload_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_impromptu_sessions_status CHECK (
        status IN (
            'whatsapp_wait',
            'push_sent_wait_ack',
            'push_acked',
            'sms_sent',
            'snoozed',
            'seen_explicitly',
            'cancelled_by_user',
            'evaded',
            'expired'
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_impromptu_sessions_status
    ON public.impromptu_sessions (status, snooze_until);

CREATE INDEX IF NOT EXISTS idx_impromptu_sessions_deadline_recipient
    ON public.impromptu_sessions (deadline_id, recipient_id);

CREATE INDEX IF NOT EXISTS idx_impromptu_sessions_recipient_id
    ON public.impromptu_sessions (recipient_id);

DROP TRIGGER IF EXISTS trg_impromptu_sessions_updated_at ON public.impromptu_sessions;
CREATE TRIGGER trg_impromptu_sessions_updated_at
    BEFORE UPDATE ON public.impromptu_sessions
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Row Level Security (RLS)
--    Backend uses SUPABASE_SERVICE_KEY (service_role). Enabling RLS with
--    explicit service_role policies blocks unintended anon/authenticated access.
-- ----------------------------------------------------------------------------
ALTER TABLE public.alert_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.impromptu_sessions ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl TEXT;
    pol TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'alert_recipients',
        'impromptu_sessions'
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
