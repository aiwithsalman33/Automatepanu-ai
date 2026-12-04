-- Up Migration
--
-- 1. Manual leads. Agents can add a lead by hand on the Leads page (a
--    phone call, a walk-in). It has no Meta leadgen_id, so that column
--    becomes optional for source = 'manual' only. created_by records who
--    added it. Deleting leads (owner/admin) needs no schema change: the
--    service role already has DELETE, and notifications / auto-message
--    rows cascade. The lead's meta_lead_events row stays 'processed', so a
--    deleted Meta lead is not re-imported by the reconciler or a backfill.
--
-- 2. Every campaign on the Ads page. meta_insights_daily only holds ads
--    that ran in a period, so paused or not-yet-started campaigns never
--    showed. meta_campaigns is the ad account's campaign list, refreshed
--    with each insights sync, and meta_ads_report lists every campaign at
--    the campaign level (zero figures when it didn't run), with its status.
--
-- SECURITY: meta_campaigns has account_id NOT NULL, RLS, a members-only
-- SELECT policy via is_account_member(); writes are wacrm_service only,
-- always scoped by account_id. meta_ads_report stays SECURITY INVOKER.

-- ------------------------------------------------------------
-- 1. Manual leads
-- ------------------------------------------------------------
ALTER TABLE public.meta_leads ALTER COLUMN leadgen_id DROP NOT NULL;
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_source_check;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_source_check CHECK (source IN ('webhook', 'reconcile', 'backfill', 'manual'));
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_leadgen_id_required CHECK (leadgen_id IS NOT NULL OR source = 'manual');
ALTER TABLE public.meta_leads
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- 2. Campaign list per ad account
-- ------------------------------------------------------------
CREATE TABLE public.meta_campaigns (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  ad_account_id     text NOT NULL CHECK (ad_account_id ~ '^act_[0-9]+$'),
  campaign_id       text NOT NULL CHECK (campaign_id ~ '^[0-9]+$'),
  name              text,
  status            text,          -- ACTIVE / PAUSED / ARCHIVED (as set)
  effective_status  text,          -- what Meta actually does (WITH_ISSUES, IN_PROCESS…)
  objective         text,
  created_time      timestamptz,
  synced_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, campaign_id)
);
CREATE INDEX meta_campaigns_ad_account_idx ON public.meta_campaigns (account_id, ad_account_id);

ALTER TABLE public.meta_campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY meta_campaigns_select ON public.meta_campaigns
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.meta_campaigns FROM PUBLIC;
GRANT SELECT ON public.meta_campaigns TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_campaigns TO wacrm_service;

-- ------------------------------------------------------------
-- meta_ads_report: as in 0010, except that at the campaign level (no
-- drill-down) every campaign of the selected ad accounts is a row, and
-- rows carry the campaign's `status` when known.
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
  ),
  -- Every campaign of the selected ad accounts, at the top level only.
  camps AS (
    SELECT c.campaign_id, c.name, c.ad_account_id, COALESCE(c.effective_status, c.status) AS status
    FROM meta_campaigns c
    JOIN meta_ad_accounts a
      ON a.account_id = c.account_id AND a.ad_account_id = c.ad_account_id AND a.is_selected
    WHERE p_level = 'campaign' AND p_campaign_id IS NULL AND p_adset_id IS NULL
      AND c.account_id = p_account
      AND (p_ad_account IS NULL OR c.ad_account_id = p_ad_account)
  ),
  all_rows AS (
    SELECT
      COALESCE(r.id, c.campaign_id) AS id,
      COALESCE(c.name, r.name) AS name,
      r.parent_name,
      COALESCE(r.campaign_id, c.campaign_id) AS campaign_id,
      r.adset_id,
      COALESCE(r.ad_account_id, c.ad_account_id) AS ad_account_id,
      c.status,
      COALESCE(r.spend, 0) AS spend,
      COALESCE(r.impressions, 0) AS impressions,
      COALESCE(r.clicks, 0) AS clicks,
      COALESCE(r.link_clicks, 0) AS link_clicks,
      COALESCE(r.leads, 0) AS leads
    FROM rows_agg r
    FULL OUTER JOIN camps c ON c.campaign_id = r.id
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
          'adAccountId', ad_account_id, 'status', status, 'spend', spend, 'impressions', impressions,
          'clicks', clicks, 'linkClicks', link_clicks, 'leads', leads)
        ORDER BY spend DESC, (status = 'ACTIVE') DESC NULLS LAST, name, id)
      FROM (
        SELECT * FROM all_rows
        ORDER BY spend DESC, (status = 'ACTIVE') DESC NULLS LAST, name, id
        LIMIT 500
      ) r
    ), '[]'::jsonb),
    'rowsTruncated', (SELECT count(*) > 500 FROM all_rows)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.meta_ads_report(uuid, date, date, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.meta_ads_report(uuid, date, date, text, text, text, text) TO wacrm_app, wacrm_service;

-- Down Migration

-- Restore 0010's report (insights rows only).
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

DROP TABLE IF EXISTS public.meta_campaigns;

DELETE FROM public.meta_leads WHERE source = 'manual';
ALTER TABLE public.meta_leads DROP COLUMN IF EXISTS created_by;
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_leadgen_id_required;
ALTER TABLE public.meta_leads DROP CONSTRAINT IF EXISTS meta_leads_source_check;
ALTER TABLE public.meta_leads
  ADD CONSTRAINT meta_leads_source_check CHECK (source IN ('webhook', 'reconcile', 'backfill'));
ALTER TABLE public.meta_leads ALTER COLUMN leadgen_id SET NOT NULL;
