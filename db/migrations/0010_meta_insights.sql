-- Up Migration
--
-- Meta Ads reporting cache.
--
-- /api/meta/cron pulls ad-level daily insights for every selected ad
-- account (last 3 days every ~2 hours; 90 days on the first run) and
-- upserts them here. The Ads page reads only this table, never Meta, so
-- it is fast and doesn't burn the ad account's rate limit.
--
-- Rows are per ad per day. Campaign, ad set and account figures are
-- sums of ad rows: spend, impressions, clicks and leads are additive.
-- Reach is not (a person reached on two days counts once), so it is not
-- stored rather than shown wrong.
--
-- SECURITY
--   * RLS; members read their own account's rows. Writes are
--     service-role only (cron), always scoped by account_id.
--   * meta_ads_report() is SECURITY INVOKER: it runs as the caller, so
--     RLS applies on top of its explicit account filter.

CREATE TABLE public.meta_insights_daily (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           uuid NOT NULL REFERENCES public.accounts (id) ON DELETE CASCADE,
  ad_account_id        text NOT NULL CHECK (ad_account_id ~ '^act_[0-9]+$'),
  date                 date NOT NULL,           -- in the ad account's time zone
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
  -- Derived from `actions` (see src/lib/meta/insights.ts leadsFromActions).
  leads                integer NOT NULL DEFAULT 0,
  -- Lead-related entries of Meta's `actions`, kept for audits.
  actions              jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- e.g. 7d_click_1d_view: the ad set's attribution setting.
  attribution_setting  text,
  synced_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, ad_account_id, ad_id, date)
);
CREATE INDEX meta_insights_daily_account_date_idx
  ON public.meta_insights_daily (account_id, date);
CREATE INDEX meta_insights_daily_campaign_idx
  ON public.meta_insights_daily (account_id, campaign_id, date);

ALTER TABLE public.meta_insights_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY meta_insights_daily_select ON public.meta_insights_daily
  FOR SELECT USING (public.is_account_member(account_id));

REVOKE ALL ON TABLE public.meta_insights_daily FROM PUBLIC;
GRANT SELECT ON public.meta_insights_daily TO wacrm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_insights_daily TO wacrm_service;

-- Sync bookkeeping per ad account (non-secret, readable by members via
-- the existing table grant).
ALTER TABLE public.meta_ad_accounts
  ADD COLUMN insights_synced_at       timestamptz,
  ADD COLUMN insights_backfilled_at   timestamptz,
  -- Claim marker so overlapping cron ticks don't sync the same account.
  ADD COLUMN insights_sync_started_at timestamptz,
  ADD COLUMN insights_sync_error      text;

-- ------------------------------------------------------------
-- meta_ads_report: everything the Ads page shows, in one call.
--
--   p_account      the caller's current account (explicit, so a member
--                  of several workspaces never gets them mixed)
--   p_from, p_to   inclusive dates (ad account time zone)
--   p_ad_account   one 'act_…' id, or NULL for every selected account
--   p_level        'campaign' | 'adset' | 'ad' for the table rows
--   p_campaign_id  optional drill-down filter (campaign → its ad sets)
--   p_adset_id     optional drill-down filter (ad set → its ads)
--
-- Returns {currency, currencies, attribution, totals, previous, series, rows}.
-- `previous` covers the same number of days just before p_from.
-- ------------------------------------------------------------
CREATE FUNCTION public.meta_ads_report(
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

-- Down Migration

DROP FUNCTION IF EXISTS public.meta_ads_report(uuid, date, date, text, text, text, text);
ALTER TABLE public.meta_ad_accounts
  DROP COLUMN IF EXISTS insights_synced_at,
  DROP COLUMN IF EXISTS insights_backfilled_at,
  DROP COLUMN IF EXISTS insights_sync_started_at,
  DROP COLUMN IF EXISTS insights_sync_error;
DROP TABLE IF EXISTS public.meta_insights_daily;
