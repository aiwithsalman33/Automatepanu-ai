import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { canEditSettings } from '@/lib/auth/roles'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { mergeLeadQuality, normalizeReport, parseAdsQuery, type AdsAdAccount, type AdsResponse } from '@/lib/meta/ads-report'
import { metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.meta')

/**
 * GET /api/meta/insights?from=YYYY-MM-DD&to=YYYY-MM-DD&adAccount=act_…|all&level=campaign|adset|ad&campaignId=…
 *
 * The Ads page's data, read from the meta_insights_daily cache (never
 * from Meta). Any member may look. Uses the caller's RLS-bound client,
 * so tenant isolation is enforced by the database as well as by the
 * explicit account filter.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId, userId, role } = await getCurrentAccount()
    const limit = checkRateLimit(`meta-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    const query = parseAdsQuery(new URL(request.url).searchParams)
    if (!query) return NextResponse.json({ error: t('invalidReportQuery') }, { status: 400 })

    const [{ data: conn, error: connErr }, { data: accts, error: acctErr }] = await Promise.all([
      supabase
        .from('meta_connections')
        .select('status')
        .eq('account_id', accountId)
        .neq('status', 'disconnected')
        .maybeSingle(),
      supabase
        .from('meta_ad_accounts')
        .select('ad_account_id, name, currency, timezone_name, insights_synced_at, insights_backfilled_at, insights_sync_error')
        .eq('account_id', accountId)
        .eq('is_selected', true)
        .order('name', { ascending: true }),
    ])
    if (connErr) throw new Error(connErr.message)
    if (acctErr) throw new Error(acctErr.message)

    const adAccounts: AdsAdAccount[] = ((accts ?? []) as Record<string, string | null>[]).map((a) => ({
      adAccountId: a.ad_account_id as string,
      name: a.name,
      currency: a.currency,
      timezoneName: a.timezone_name,
      syncedAt: a.insights_synced_at,
      backfilledAt: a.insights_backfilled_at,
      syncError: a.insights_sync_error,
    }))

    let report: AdsResponse['report'] = null
    if (conn && adAccounts.length) {
      const { data, error } = await supabase.rpc('meta_ads_report', {
        p_account: accountId,
        p_from: query.from,
        p_to: query.to,
        p_ad_account: query.adAccount,
        p_level: query.level,
        p_campaign_id: query.campaignId,
        p_adset_id: query.adsetId,
      })
      if (error) throw new Error(error.message)
      report = normalizeReport(data)

      // Lead quality from the CRM, bucketed by the same ad-account days.
      const tz =
        adAccounts.find((a) => a.adAccountId === query.adAccount)?.timezoneName ?? adAccounts[0]?.timezoneName ?? 'UTC'
      const { data: quality, error: qErr } = await supabase.rpc('meta_lead_quality', {
        p_account: accountId,
        p_from: query.from,
        p_to: query.to,
        p_tz: tz,
        p_level: query.level,
        p_campaign_id: query.campaignId,
        p_adset_id: query.adsetId,
      })
      // Not fatal: the report is still useful without the column.
      if (qErr) console.warn('[meta] lead quality failed:', qErr.message)
      else report = mergeLeadQuality(report, quality)
    }

    const body: AdsResponse = {
      connection: ((conn as { status?: AdsResponse['connection'] } | null)?.status ?? 'not_connected'),
      adAccounts,
      report,
      canSync: canEditSettings(role),
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    return metaErrorResponse(err, 'insights GET')
  }
}
