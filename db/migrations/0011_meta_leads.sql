-- Up Migration
--
-- Meta Lead Ads capture.
--
-- A selected Facebook Page sends a `leadgen` webhook for every new lead.
-- /api/meta/leads/webhook records the event (meta_lead_events, one row per
-- leadgen_id per account, so Meta's retries are no-ops), fetches the lead
-- with the Page token, stores it in meta_leads and links or creates a CRM
-- contact. /api/meta/cron re-reads each form's recent leads every ~15
-- minutes to pick up anything a missed webhook dropped.
--
-- SECURITY
--   * account_id NOT NULL on every table, RLS, policies via
--     is_account_member(). Members read leads and forms; lead events are
--     admin-only (raw payloads, error details).
--   * Writes go through server routes / the webhook with the service role,
--     always scoped by account_id: status changes need agent+, field
--     mapping and backfill need admin (checked in the route).

CREATE TABLE public.meta_lead_forms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  page_id          text NOT NULL CHECK (page_id ~ '^[0-9]+$'),
  form_id          text NOT NULL CHECK (form_id ~ '^[0-9]+$'),
  name             text,
  status           text,                               -- ACTIVE / ARCHIVED …
  locale           text,
  -- Meta's form questions: [{key, label, type}]
  questions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Question key → CRM field: name | first_name | last_name | email |
  -- phone | city | custom | ignore. Unmapped keys use the defaults in
  -- src/lib/meta/lead-fields.ts.
  field_mapping    jsonb NOT NULL DEFAULT '{}'::jsonb,
  leads_synced_at  timestamptz,                         -- reconciliation watermark
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, form_id)
);
CREATE INDEX meta_lead_forms_page_idx ON public.meta_lead_forms (account_id, page_id);

CREATE TABLE public.meta_leads (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  leadgen_id         text NOT NULL CHECK (leadgen_id ~ '^[0-9]+$'),
  page_id            text,
  form_id            text,
  ad_id              text,
  ad_name            text,
  adset_id           text,
  adset_name         text,
  campaign_id        text,
  campaign_name      text,
  platform           text,                              -- fb / ig / …
  is_organic         boolean NOT NULL DEFAULT false,
  created_time       timestamptz NOT NULL,              -- when the person submitted
  -- Meta's raw answers: [{name, values[]}]
  field_data         jsonb NOT NULL DEFAULT '[]'::jsonb,
  full_name          text,
  email              text,
  phone              text,                              -- E.164 with +, or NULL
  phone_raw          text,                              -- as typed, when it didn't parse
  city               text,
  company            text,
  -- Answers not mapped to a CRM field: [{key, label, value}]
  answers            jsonb NOT NULL DEFAULT '[]'::jsonb,
  contact_id         uuid REFERENCES public.contacts (id) ON DELETE SET NULL,
  contact_created    boolean NOT NULL DEFAULT false,
  -- WhatsApp opt-in from the form's custom disclaimer checkbox(es):
  -- true = ticked, false = shown but not ticked, NULL = the form has none.
  whatsapp_consent   boolean,
  -- Proof: Meta's custom_disclaimer_responses as received, plus when.
  consent_responses  jsonb,
  status             text NOT NULL DEFAULT 'new'
                       CHECK (status IN ('new', 'contacted', 'qualified', 'won', 'lost', 'invalid')),
  status_changed_at  timestamptz,
  assigned_to        uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  source             text NOT NULL DEFAULT 'webhook'
                       CHECK (source IN ('webhook', 'reconcile', 'backfill')),
  -- Automatic WhatsApp template (Phase 6). NULL = no rule applied.
  auto_message_status text
                       CHECK (auto_message_status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  auto_message_error  text,
  auto_message_id     uuid REFERENCES public.messages (id) ON DELETE SET NULL,
  auto_message_at     timestamptz,
  -- First inbound WhatsApp message from the lead after it arrived.
  replied_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, leadgen_id)
);
CREATE INDEX meta_leads_account_created_idx ON public.meta_leads (account_id, created_time DESC, id DESC);
CREATE INDEX meta_leads_account_status_idx ON public.meta_leads (account_id, status);
CREATE INDEX meta_leads_account_form_idx ON public.meta_leads (account_id, form_id);
CREATE INDEX meta_leads_account_campaign_idx ON public.meta_leads (account_id, campaign_id);
-- Same-phone lookups (auto-reply dedupe, contact linking).
CREATE INDEX meta_leads_account_phone_idx ON public.meta_leads (account_id, phone, created_time DESC)
  WHERE phone IS NOT NULL;
CREATE INDEX meta_leads_contact_idx ON public.meta_leads (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX meta_leads_account_page_idx ON public.meta_leads (account_id, page_id);
-- Status webhook → lead (message-status-sync).
CREATE INDEX meta_leads_auto_message_idx ON public.meta_leads (auto_message_id) WHERE auto_message_id IS NOT NULL;

CREATE TABLE public.meta_lead_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  leadgen_id    text NOT NULL CHECK (leadgen_id ~ '^[0-9]+$'),
  page_id       text,
  form_id       text,
  source        text NOT NULL DEFAULT 'webhook'
                  CHECK (source IN ('webhook', 'reconcile', 'backfill')),
  -- The webhook's `value` object (ids and created_time only; no answers).
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'received'
                  CHECK (status IN ('received', 'processed', 'failed')),
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (account_id, leadgen_id)
);
-- Failed / stuck events the reconciler retries.
CREATE INDEX meta_lead_events_pending_idx ON public.meta_lead_events (account_id, received_at)
  WHERE status <> 'processed';

-- Reconciliation bookkeeping per Page.
ALTER TABLE public.meta_pages
  ADD COLUMN leads_synced_at              timestamptz,
  ADD COLUMN leads_sync_started_at        timestamptz,  -- claim marker
  ADD COLUMN leads_backfill_requested_at  timestamptz,
  ADD COLUMN leads_backfilled_at          timestamptz,
  ADD COLUMN leads_sync_error             text;
GRANT SELECT (leads_synced_at, leads_sync_started_at, leads_backfill_requested_at,
              leads_backfilled_at, leads_sync_error)
  ON public.meta_pages TO wacrm_app;

-- Country code (digits, no +) for lead phone numbers typed without one.
-- NULL = META_LEADS_DEFAULT_COUNTRY_CODE, else 91 (India).
ALTER TABLE public.accounts
  ADD COLUMN lead_phone_country_code text CHECK (lead_phone_country_code ~ '^[1-9][0-9]{0,3}$');

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_lead_forms
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_leads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_lead_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_lead_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY meta_lead_forms_select ON public.meta_lead_forms
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY meta_leads_select ON public.meta_leads
  FOR SELECT USING (public.is_account_member(account_id));
CREATE POLICY meta_lead_events_select ON public.meta_lead_events
  FOR SELECT USING (public.is_account_member(account_id, 'admin'::public.account_role_enum));

REVOKE ALL ON TABLE public.meta_lead_forms, public.meta_leads, public.meta_lead_events FROM PUBLIC;
GRANT SELECT ON public.meta_lead_forms, public.meta_leads, public.meta_lead_events TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.meta_lead_forms, public.meta_leads, public.meta_lead_events
  TO wacrm_service;

-- In-app notification for a new lead.
ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'lead_received'));
ALTER TABLE public.notifications
  ADD COLUMN lead_id uuid REFERENCES public.meta_leads (id) ON DELETE CASCADE;

-- ------------------------------------------------------------
-- meta_lead_quality: what happened to Meta leads in the CRM, per
-- campaign / ad set / ad, for the Ads page "Lead quality" column.
-- SECURITY INVOKER, so RLS applies on top of the explicit account filter.
--
-- Leads are bucketed by submission date in p_tz (the ad account's time
-- zone, the same days the insights use). Returns
--   {"<id>": {"crm": n, "replied": n, "deals": n}}
-- replied = the lead's contact wrote to us on WhatsApp after the lead
-- arrived; deals = a deal was opened for that contact after it arrived.
-- ------------------------------------------------------------
CREATE FUNCTION public.meta_lead_quality(
  p_account uuid,
  p_from date,
  p_to date,
  p_tz text DEFAULT 'UTC',
  p_level text DEFAULT 'campaign',
  p_campaign_id text DEFAULT NULL,
  p_adset_id text DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY INVOKER
  SET search_path TO 'public'
  AS $$
DECLARE
  v_tz text := COALESCE(NULLIF(p_tz, ''), 'UTC');
  v_result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  IF p_level NOT IN ('campaign', 'adset', 'ad') THEN
    RAISE EXCEPTION 'invalid level' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    v_tz := 'UTC';
  END IF;

  SELECT COALESCE(jsonb_object_agg(id, jsonb_build_object('crm', crm, 'replied', replied, 'deals', deals)), '{}'::jsonb)
  INTO v_result
  FROM (
    SELECT
      CASE p_level WHEN 'campaign' THEN l.campaign_id WHEN 'adset' THEN l.adset_id ELSE l.ad_id END AS id,
      count(*) AS crm,
      count(*) FILTER (WHERE l.replied_at IS NOT NULL OR EXISTS (
        SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.account_id = p_account AND c.contact_id = l.contact_id
          AND m.sender_type = 'customer' AND m.created_at >= l.created_time
      )) AS replied,
      count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM deals d
        WHERE d.account_id = p_account AND d.contact_id = l.contact_id AND d.created_at >= l.created_time
      )) AS deals
    FROM meta_leads l
    WHERE l.account_id = p_account
      AND (p_campaign_id IS NULL OR l.campaign_id = p_campaign_id)
      AND (p_adset_id IS NULL OR l.adset_id = p_adset_id)
      AND (l.created_time AT TIME ZONE v_tz)::date BETWEEN p_from AND p_to
    GROUP BY 1
  ) q
  WHERE id IS NOT NULL;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.meta_lead_quality(uuid, date, date, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.meta_lead_quality(uuid, date, date, text, text, text, text) TO wacrm_app, wacrm_service;

COMMENT ON TABLE public.meta_leads IS
  'Leads captured from Meta Lead Ads forms. One row per leadgen_id per account.';
COMMENT ON TABLE public.meta_lead_events IS
  'Idempotency + retry log for leadgen webhooks and reconciliation. Admin-readable.';

-- Down Migration

DROP FUNCTION IF EXISTS public.meta_lead_quality(uuid, date, date, text, text, text, text);
ALTER TABLE public.accounts DROP COLUMN IF EXISTS lead_phone_country_code;
ALTER TABLE public.notifications DROP COLUMN IF EXISTS lead_id;
DELETE FROM public.notifications WHERE type <> 'conversation_assigned';
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type = 'conversation_assigned');
ALTER TABLE public.meta_pages
  DROP COLUMN IF EXISTS leads_synced_at,
  DROP COLUMN IF EXISTS leads_sync_started_at,
  DROP COLUMN IF EXISTS leads_backfill_requested_at,
  DROP COLUMN IF EXISTS leads_backfilled_at,
  DROP COLUMN IF EXISTS leads_sync_error;
DROP TABLE IF EXISTS public.meta_lead_events;
DROP TABLE IF EXISTS public.meta_leads;
DROP TABLE IF EXISTS public.meta_lead_forms;
