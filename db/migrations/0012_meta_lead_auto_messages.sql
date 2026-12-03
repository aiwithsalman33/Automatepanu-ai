-- Up Migration
--
-- Automatic WhatsApp template for new Meta leads.
--
-- An automation with the `meta_lead_received` trigger sends an approved
-- template to the lead. This table is the per-rule ledger:
--
--   * Idempotency: one row per (lead_id, automation_id), so a rule messages
--     a lead at most once, whatever retries or re-deliveries happen.
--   * Duplicate phones: the engine skips a lead whose number already got an
--     auto-message in the last N hours (default 24), found here by
--     (account_id, phone, created_at).
--   * Status: pending → sent → delivered → read, or failed / skipped, with
--     Meta's error explained. The lead's own auto_message_* columns
--     (migration 0011) mirror the latest attempt for the Leads table.
--   * Consent proof: what the lead agreed to at the time of sending.
--
-- SECURITY
--   account_id NOT NULL, RLS on, members can read. All writes go through
--   the service role (automation engine, WhatsApp status webhook), which
--   always filters by account_id.

CREATE TABLE public.meta_lead_auto_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  lead_id        uuid NOT NULL REFERENCES public.meta_leads (id) ON DELETE CASCADE,
  automation_id  uuid NOT NULL REFERENCES public.automations (id) ON DELETE CASCADE,
  phone          text,
  template_name  text,
  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  -- Plain-language reason for failed / skipped, and Meta's code when there is one.
  error          text,
  error_code     integer,
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  message_id     uuid REFERENCES public.messages (id) ON DELETE SET NULL,
  wamid          text,
  -- {whatsapp_consent, responses, received_at, required, checked_at}
  consent_proof  jsonb,
  sent_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meta_lead_auto_messages_lead_rule_uniq UNIQUE (lead_id, automation_id)
);

CREATE INDEX meta_lead_auto_messages_phone_idx
  ON public.meta_lead_auto_messages (account_id, phone, created_at DESC);
CREATE INDEX meta_lead_auto_messages_message_idx
  ON public.meta_lead_auto_messages (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX meta_lead_auto_messages_automation_idx
  ON public.meta_lead_auto_messages (automation_id);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_lead_auto_messages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_lead_auto_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY meta_lead_auto_messages_select ON public.meta_lead_auto_messages
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.meta_lead_auto_messages FROM PUBLIC;
GRANT SELECT ON public.meta_lead_auto_messages TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_lead_auto_messages TO wacrm_service;

COMMENT ON TABLE public.meta_lead_auto_messages IS
  'One automatic WhatsApp template per (lead, automation): idempotency, status and consent proof.';

-- Down Migration

DROP TABLE IF EXISTS public.meta_lead_auto_messages;
