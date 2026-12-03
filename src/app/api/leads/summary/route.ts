import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { metaErrorResponse } from '@/lib/meta/route-helpers'
import { normalizeReport } from '@/lib/meta/ads-report'
import { dayStartIso } from '@/lib/meta/leads-query'

function validTz(tz: string | null): string {
  if (!tz || tz.length > 64) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'UTC'
  }
}

/** YYYY-MM-DD of `date` in `tz`. */
function ymd(date: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/**
 * GET /api/leads/summary?tz= — the Home "Meta leads" card: leads today and
 * in the last 7 days (vs the 7 before), how many are still New, how many
 * of the week's leads replied on WhatsApp, cost per lead from the Ads
 * report (single-currency only), and the latest three. Any member; RLS
 * client.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    const tz = validTz(new URL(request.url).searchParams.get('tz'))
    const nowDate = new Date()
    const now = nowDate.getTime()
    const d7 = new Date(now - 7 * 86400_000).toISOString()
    const d14 = new Date(now - 14 * 86400_000).toISOString()
    const today = ymd(nowDate, tz)
    const todayStart = dayStartIso(today, tz)
    const weekFrom = ymd(new Date(now - 6 * 86400_000), tz)
    const count = () => supabase.from('meta_leads').select('id', { count: 'exact', head: true }).eq('account_id', accountId)

    const [conn, last7, prev7, fresh, todayCount, replied7, latest, report] = await Promise.all([
      supabase.from('meta_connections').select('status').eq('account_id', accountId).neq('status', 'disconnected').maybeSingle(),
      count().gte('created_time', d7),
      count().gte('created_time', d14).lt('created_time', d7),
      count().eq('status', 'new'),
      count().gte('created_time', todayStart),
      count().gte('created_time', d7).not('replied_at', 'is', null),
      supabase
        .from('meta_leads')
        .select('id, full_name, phone, email, created_time, status')
        .eq('account_id', accountId)
        .order('created_time', { ascending: false })
        .limit(3),
      // Spend and Meta-reported leads for the same week, all selected ad accounts.
      supabase.rpc('meta_ads_report', {
        p_account: accountId,
        p_from: weekFrom,
        p_to: today,
        p_ad_account: null,
        p_level: 'campaign',
        p_campaign_id: null,
        p_adset_id: null,
      }),
    ])
    if (latest.error) throw new Error(latest.error.message)

    let costPerLead: { value: number; currency: string } | null = null
    if (!report.error && report.data) {
      const r = normalizeReport(report.data)
      if (r.currencies.length === 1 && r.totals.leads > 0) {
        costPerLead = { value: r.totals.spend / r.totals.leads, currency: r.currencies[0] }
      }
    }

    return NextResponse.json(
      {
        connected: Boolean(conn.data),
        today: todayCount.count ?? 0,
        last7: last7.count ?? 0,
        prev7: prev7.count ?? 0,
        newCount: fresh.count ?? 0,
        replied7: replied7.count ?? 0,
        costPerLead,
        latest: latest.data ?? [],
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'leads summary GET')
  }
}
