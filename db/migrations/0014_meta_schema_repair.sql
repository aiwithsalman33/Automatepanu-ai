-- Up Migration
--
-- Repair the Meta Ads & Leads schema.
--
-- Production had migrations 0009–0013 recorded as applied, yet
-- meta_ad_accounts.insights_sync_started_at (0010) and
-- meta_pages.leads_sync_started_at (0011) did not exist, so the cron's
-- insights and leads ticks failed every minute. The Meta tables had been
-- recreated outside the migrations.
--
-- Everything below is idempotent: on a database that already matches
-- 0009–0013 it changes nothing. It re-adds every missing column, table,
-- index, trigger, policy and function from 0010–0013, and re-asserts the
-- security set-up of 0009:
--   * RLS on, members-only SELECT policies via is_account_member()
--   * token columns (access_token, page_access_token, app_secret,
--     webhook_verify_token) are NOT readable by wacrm_app
--   * writes are wacrm_service only

-- ------------------------------------------------------------
-- 0010: insights bookkeeping and cache
-- ------------------------------------------------------------
ALTER TABLE public.meta_ad_accounts
  ADD COLUMN IF NOT EXISTS insights_synced_at       timestamptz,
  ADD COLUMN IF NOT EXISTS insights_backfilled_at   timestamptz,
  ADD COLUMN IF NOT EXISTS insights_sync_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS insights_sync_error      text;

CREATE TABLE IF NOT EXISTS public.meta_insights_daily (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  ad_account_id        text NOT NULL CHECK (ad_account_id ~ '^act_[0-9]+$'),
  date                 date NOT NULL,
  campaign_id          text,
  campaign_name        text,
  adset_id             text,
  adset_name           text,
  ad_id                text NOT NULL,
  ad_name              text,
  currency             text,
  spend                numeric(14, 2) NOT NULL DEFAULT 0,
  impressions          bigint NOT NULL DEFAULT 0,
  clicks               bigint NOT NULL DEFAULT 0,
  link_clicks          bigint NOT NULL DEFAULT 0,
  leads                integer NOT NULL DEFAULT 0,
  actions              jsonb NOT NULL DEFAULT '[]'::jsonb,
  attribution_setting  text,
  synced_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, ad_account_id, ad_id, date)
);
CREATE INDEX IF NOT EXISTS meta_insights_daily_account_date_idx
  ON public.meta_insights_daily (account_id, date);
CREATE INDEX IF NOT EXISTS meta_insights_daily_campaign_idx
  ON public.meta_insights_daily (account_id, campaign_id, date);

-- ------------------------------------------------------------
-- 0011: lead capture
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.meta_lead_forms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  page_id          text NOT NULL CHECK (page_id ~ '^[0-9]+$'),
  form_id          text NOT NULL CHECK (form_id ~ '^[0-9]+$'),
  name             text,
  status           text,
  locale           text,
  questions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  field_mapping    jsonb NOT NULL DEFAULT '{}'::jsonb,
  leads_synced_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, form_id)
);
CREATE INDEX IF NOT EXISTS meta_lead_forms_page_idx ON public.meta_lead_forms (account_id, page_id);

CREATE TABLE IF NOT EXISTS public.meta_leads (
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
  platform           text,
  is_organic         boolean NOT NULL DEFAULT false,
  created_time       timestamptz NOT NULL,
  field_data         jsonb NOT NULL DEFAULT '[]'::jsonb,
  full_name          text,
  email              text,
  phone              text,
  phone_raw          text,
  city               text,
  company            text,
  answers            jsonb NOT NULL DEFAULT '[]'::jsonb,
  contact_id         uuid REFERENCES public.contacts (id) ON DELETE SET NULL,
  contact_created    boolean NOT NULL DEFAULT false,
  whatsapp_consent   boolean,
  consent_responses  jsonb,
  status             text NOT NULL DEFAULT 'new'
                       CHECK (status IN ('new', 'contacted', 'qualified', 'won', 'lost', 'invalid')),
  status_changed_at  timestamptz,
  assigned_to        uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  source             text NOT NULL DEFAULT 'webhook'
                       CHECK (source IN ('webhook', 'reconcile', 'backfill')),
  auto_message_status text
                       CHECK (auto_message_status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  auto_message_error  text,
  auto_message_id     uuid REFERENCES public.messages (id) ON DELETE SET NULL,
  auto_message_at     timestamptz,
  replied_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, leadgen_id)
);
CREATE INDEX IF NOT EXISTS meta_leads_account_created_idx ON public.meta_leads (account_id, created_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS meta_leads_account_status_idx ON public.meta_leads (account_id, status);
CREATE INDEX IF NOT EXISTS meta_leads_account_form_idx ON public.meta_leads (account_id, form_id);
CREATE INDEX IF NOT EXISTS meta_leads_account_campaign_idx ON public.meta_leads (account_id, campaign_id);
CREATE INDEX IF NOT EXISTS meta_leads_account_phone_idx ON public.meta_leads (account_id, phone, created_time DESC)
  WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS meta_leads_contact_idx ON public.meta_leads (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meta_leads_account_page_idx ON public.meta_leads (account_id, page_id);
CREATE INDEX IF NOT EXISTS meta_leads_auto_message_idx ON public.meta_leads (auto_message_id) WHERE auto_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.meta_lead_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  leadgen_id    text NOT NULL CHECK (leadgen_id ~ '^[0-9]+$'),
  page_id       text,
  form_id       text,
  source        text NOT NULL DEFAULT 'webhook'
                  CHECK (source IN ('webhook', 'reconcile', 'backfill')),
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'received'
                  CHECK (status IN ('received', 'processed', 'failed')),
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (account_id, leadgen_id)
);
CREATE INDEX IF NOT EXISTS meta_lead_events_pending_idx ON public.meta_lead_events (account_id, received_at)
  WHERE status <> 'processed';

ALTER TABLE public.meta_pages
  ADD COLUMN IF NOT EXISTS leads_synced_at              timestamptz,
  ADD COLUMN IF NOT EXISTS leads_sync_started_at        timestamptz,
  ADD COLUMN IF NOT EXISTS leads_backfill_requested_at  timestamptz,
  ADD COLUMN IF NOT EXISTS leads_backfilled_at          timestamptz,
  ADD COLUMN IF NOT EXISTS leads_sync_error             text;

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS lead_phone_country_code text CHECK (lead_phone_country_code ~ '^[1-9][0-9]{0,3}$');

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'lead_received'));
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES public.meta_leads (id) ON DELETE CASCADE;

-- ------------------------------------------------------------
-- 0012: automatic WhatsApp template ledger
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.meta_lead_auto_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  lead_id        uuid NOT NULL REFERENCES public.meta_leads (id) ON DELETE CASCADE,
  automation_id  uuid NOT NULL REFERENCES public.automations (id) ON DELETE CASCADE,
  phone          text,
  template_name  text,
  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  error          text,
  error_code     integer,
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  message_id     uuid REFERENCES public.messages (id) ON DELETE SET NULL,
  wamid          text,
  consent_proof  jsonb,
  sent_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meta_lead_auto_messages_lead_rule_uniq UNIQUE (lead_id, automation_id)
);
CREATE INDEX IF NOT EXISTS meta_lead_auto_messages_phone_idx
  ON public.meta_lead_auto_messages (account_id, phone, created_at DESC);
CREATE INDEX IF NOT EXISTS meta_lead_auto_messages_message_idx
  ON public.meta_lead_auto_messages (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meta_lead_auto_messages_automation_idx
  ON public.meta_lead_auto_messages (automation_id);

-- ------------------------------------------------------------
-- 0013: pasted-token connect
-- ------------------------------------------------------------
ALTER TABLE public.meta_connections
  ADD COLUMN IF NOT EXISTS app_id               text,
  ADD COLUMN IF NOT EXISTS app_secret           text,
  ADD COLUMN IF NOT EXISTS webhook_verify_token text;
CREATE UNIQUE INDEX IF NOT EXISTS meta_connections_verify_token_uniq
  ON public.meta_connections (webhook_verify_token)
  WHERE webhook_verify_token IS NOT NULL;

-- ------------------------------------------------------------
-- 0009 indexes the connect flow and the leadgen webhook rely on
-- ------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS meta_connections_account_uniq
  ON public.meta_connections (account_id)
  WHERE status <> 'disconnected';
CREATE INDEX IF NOT EXISTS meta_connections_account_idx ON public.meta_connections (account_id);
CREATE INDEX IF NOT EXISTS meta_ad_accounts_selected_idx
  ON public.meta_ad_accounts (account_id) WHERE is_selected;
CREATE UNIQUE INDEX IF NOT EXISTS meta_pages_selected_page_uniq
  ON public.meta_pages (page_id) WHERE is_selected;
CREATE INDEX IF NOT EXISTS meta_pages_selected_idx
  ON public.meta_pages (account_id) WHERE is_selected;

-- ------------------------------------------------------------
-- updated_at triggers
-- ------------------------------------------------------------
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_connections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ad_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_pages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_lead_forms
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_leads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_lead_auto_messages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ------------------------------------------------------------
-- Row level security and members-only read policies
-- ------------------------------------------------------------
ALTER TABLE public.meta_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_insights_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_lead_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_lead_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_lead_auto_messages ENABLE ROW LEVEL SECURITY;

-- Recreated so a hand-made policy with a looser rule can't survive.
DROP POLICY IF EXISTS meta_connections_select ON public.meta_connections;
CREATE POLICY meta_connections_select ON public.meta_connections
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_ad_accounts_select ON public.meta_ad_accounts;
CREATE POLICY meta_ad_accounts_select ON public.meta_ad_accounts
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_pages_select ON public.meta_pages;
CREATE POLICY meta_pages_select ON public.meta_pages
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_insights_daily_select ON public.meta_insights_daily;
CREATE POLICY meta_insights_daily_select ON public.meta_insights_daily
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_lead_forms_select ON public.meta_lead_forms;
CREATE POLICY meta_lead_forms_select ON public.meta_lead_forms
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_leads_select ON public.meta_leads;
CREATE POLICY meta_leads_select ON public.meta_leads
  FOR SELECT USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS meta_lead_events_select ON public.meta_lead_events;
CREATE POLICY meta_lead_events_select ON public.meta_lead_events
  FOR SELECT USING (public.is_account_member(account_id, 'admin'::public.account_role_enum));
DROP POLICY IF EXISTS meta_lead_auto_messages_select ON public.meta_lead_auto_messages;
CREATE POLICY meta_lead_auto_messages_select ON public.meta_lead_auto_messages
  FOR SELECT USING (public.is_account_member(account_id));

-- ------------------------------------------------------------
-- Grants. Revoking table-level SELECT also drops column grants, so the
-- token-bearing tables are reset and then given exactly the 0009/0011
-- column lists: no token column is ever readable by wacrm_app.
-- ------------------------------------------------------------
REVOKE ALL ON TABLE
  public.meta_connections, public.meta_ad_accounts, public.meta_pages,
  public.meta_insights_daily, public.meta_lead_forms, public.meta_leads,
  public.meta_lead_events, public.meta_lead_auto_messages
  FROM PUBLIC, wacrm_app;

GRANT SELECT (
  id, account_id, meta_user_id, meta_user_name, business_id, business_name,
  client_business_id, token_type, token_expires_at, scopes, status,
  connected_by, connected_at, last_checked_at, last_error, created_at, updated_at
) ON public.meta_connections TO wacrm_app;

GRANT SELECT (
  id, account_id, connection_id, page_id, name, tasks, is_selected,
  leadgen_subscribed_at, last_error, created_at, updated_at,
  leads_synced_at, leads_sync_started_at, leads_backfill_requested_at,
  leads_backfilled_at, leads_sync_error
) ON public.meta_pages TO wacrm_app;

GRANT SELECT ON
  public.meta_ad_accounts, public.meta_insights_daily, public.meta_lead_forms,
  public.meta_leads, public.meta_lead_events, public.meta_lead_auto_messages
  TO wacrm_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.meta_connections, public.meta_ad_accounts, public.meta_pages,
  public.meta_insights_daily, public.meta_lead_forms, public.meta_leads,
  public.meta_lead_events, public.meta_lead_auto_messages
  TO wacrm_service;

-- ------------------------------------------------------------
-- Report functions (same bodies as 0010 / 0011)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.meta_ads_report(
  p_account uuid,
  p_from date,
  p_to date,
  p_ad_account text DEFAULT NULL,
  p_level text DEFAULT 'campaign',
  p_campaign_id text DEFAULT NULL,
  p_adset_id text DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY INVOKER
  SET search_path TO 'public'
  AS $$
DECLARE
  v_days integer;
  v_prev_from date;
  v_prev_to date;
  v_result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  IF p_level NOT IN ('campaign', 'adset', 'ad') THEN
    RAISE EXCEPTION 'invalid level' USING ERRCODE = '22023';
  END IF;
  v_days := p_to - p_from + 1;
  v_prev_to := p_from - 1;
  v_prev_from := p_from - v_days;

  WITH
  scope AS (
    -- Only ad accounts still selected in Settings.
    SELECT i.*
    FROM meta_insights_daily i
    JOIN meta_ad_accounts a
      ON a.account_id = i.account_id AND a.ad_account_id = i.ad_account_id AND a.is_selected
    WHERE i.account_id = p_account
      AND (p_ad_account IS NULL OR i.ad_account_id = p_ad_account)
      AND (p_campaign_id IS NULL OR i.campaign_id = p_campaign_id)
      AND (p_adset_id IS NULL OR i.adset_id = p_adset_id)
      AND i.date BETWEEN v_prev_from AND p_to
  ),
  cur AS (SELECT * FROM scope WHERE date >= p_from),
  prev AS (SELECT * FROM scope WHERE date <= v_prev_to),
  rows_agg AS (
    SELECT
      CASE p_level WHEN 'campaign' THEN campaign_id WHEN 'adset' THEN adset_id ELSE ad_id END AS id,
      -- Latest name wins (names can be edited in Ads Manager).
      (array_agg(CASE p_level WHEN 'campaign' THEN campaign_name WHEN 'adset' THEN adset_name ELSE ad_name END
                 ORDER BY date DESC))[1] AS name,
      (array_agg(CASE p_level WHEN 'campaign' THEN NULL WHEN 'adset' THEN campaign_name ELSE adset_name END
                 ORDER BY date DESC))[1] AS parent_name,
      (array_agg(campaign_id ORDER BY date DESC))[1] AS campaign_id,
      (array_agg(adset_id ORDER BY date DESC))[1] AS adset_id,
      min(ad_account_id) AS ad_account_id,
      sum(spend) AS spend,
      sum(impressions) AS impressions,
      sum(clicks) AS clicks,
      sum(link_clicks) AS link_clicks,
      sum(leads) AS leads
    FROM cur
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'previousFrom', v_prev_from,
    'previousTo', v_prev_to,
    'currencies', COALESCE((SELECT jsonb_agg(DISTINCT currency) FROM cur WHERE currency IS NOT NULL), '[]'::jsonb),
    'attribution', COALESCE((SELECT jsonb_agg(DISTINCT attribution_setting) FROM cur WHERE attribution_setting IS NOT NULL), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object(
        'spend', COALESCE(sum(spend), 0), 'impressions', COALESCE(sum(impressions), 0),
        'clicks', COALESCE(sum(clicks), 0), 'linkClicks', COALESCE(sum(link_clicks), 0),
        'leads', COALESCE(sum(leads), 0)) FROM cur),
    'previous', (SELECT jsonb_build_object(
        'spend', COALESCE(sum(spend), 0), 'impressions', COALESCE(sum(impressions), 0),
        'clicks', COALESCE(sum(clicks), 0), 'linkClicks', COALESCE(sum(link_clicks), 0),
        'leads', COALESCE(sum(leads), 0), 'days', count(DISTINCT date)) FROM prev),
    'series', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'date', d::date,
          'spend', COALESCE(s.spend, 0), 'impressions', COALESCE(s.impressions, 0),
          'clicks', COALESCE(s.clicks, 0), 'leads', COALESCE(s.leads, 0))
        ORDER BY d)
      FROM generate_series(p_from, p_to, interval '1 day') d
      LEFT JOIN (
        SELECT date, sum(spend) spend, sum(impressions) impressions, sum(clicks) clicks, sum(leads) leads
        FROM cur GROUP BY date
      ) s ON s.date = d::date
    ), '[]'::jsonb),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'id', id, 'name', name, 'parentName', parent_name, 'campaignId', campaign_id, 'adsetId', adset_id,
          'adAccountId', ad_account_id, 'spend', spend, 'impressions', impressions,
          'clicks', clicks, 'linkClicks', link_clicks, 'leads', leads)
        ORDER BY spend DESC, id)
      FROM (SELECT * FROM rows_agg ORDER BY spend DESC, id LIMIT 500) r
    ), '[]'::jsonb),
    'rowsTruncated', (SELECT count(*) > 500 FROM rows_agg)
  ) INTO v_result;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.meta_ads_report(uuid, date, date, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.meta_ads_report(uuid, date, date, text, text, text, text) TO wacrm_app, wacrm_service;

CREATE OR REPLACE FUNCTION public.meta_lead_quality(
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

-- Down Migration
--
-- Nothing to undo: this migration only restores what 0009–0013 define,
-- and their own down migrations remove it.
