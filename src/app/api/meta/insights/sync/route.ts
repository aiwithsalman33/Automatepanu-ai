import { after, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { markAccountDue, runInsightsSync } from '@/lib/meta/insights-sync'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

/**
 * POST /api/meta/insights/sync — owner/admin "Sync now" on the Ads page.
 * Marks the workspace's ad accounts due and starts syncing them after
 * the response; the page polls GET /api/meta/insights for the result.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-sync:${userId}`, RATE_LIMITS.metaSync)
    if (!limit.success) return rateLimitResponse(limit)

    await markAccountDue(accountId)
    after(async () => {
      try {
        await runInsightsSync({ accountId, limit: 10 })
      } catch (err) {
        console.error('[meta] manual sync failed:', err instanceof Error ? err.message : err)
      }
    })
    return NextResponse.json({ accepted: true }, { status: 202 })
  } catch (err) {
    return metaErrorResponse(err, 'insights sync POST')
  }
}
