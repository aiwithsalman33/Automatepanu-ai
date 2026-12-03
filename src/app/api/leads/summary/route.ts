import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { metaErrorResponse } from '@/lib/meta/route-helpers'

/**
 * GET /api/leads/summary — the Home "Meta leads" card: leads in the last
 * 7 days vs the 7 before, how many are still New, and the latest three.
 * Any member; RLS client.
 */
export async function GET() {
  try {
    const { supabase, accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`leads-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)

    const now = Date.now()
    const d7 = new Date(now - 7 * 86400_000).toISOString()
    const d14 = new Date(now - 14 * 86400_000).toISOString()
    const count = () => supabase.from('meta_leads').select('id', { count: 'exact', head: true }).eq('account_id', accountId)

    const [conn, last7, prev7, fresh, latest] = await Promise.all([
      supabase.from('meta_connections').select('status').eq('account_id', accountId).neq('status', 'disconnected').maybeSingle(),
      count().gte('created_time', d7),
      count().gte('created_time', d14).lt('created_time', d7),
      count().eq('status', 'new'),
      supabase
        .from('meta_leads')
        .select('id, full_name, phone, email, created_time, status')
        .eq('account_id', accountId)
        .order('created_time', { ascending: false })
        .limit(3),
    ])
    if (latest.error) throw new Error(latest.error.message)

    return NextResponse.json(
      {
        connected: Boolean(conn.data),
        last7: last7.count ?? 0,
        prev7: prev7.count ?? 0,
        newCount: fresh.count ?? 0,
        latest: latest.data ?? [],
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'leads summary GET')
  }
}
