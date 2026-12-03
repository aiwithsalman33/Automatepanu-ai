import { after, NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { requestBackfill, runLeadsReconcile } from '@/lib/meta/lead-reconcile'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.leads')

/**
 * POST /api/meta/leads/backfill — owner/admin "Backfill last 90 days".
 * Flags every selected Page of the caller's workspace and starts reading
 * after the response; already-stored leads are skipped (idempotent).
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-leads-backfill:${userId}`, RATE_LIMITS.metaSync)
    if (!limit.success) return rateLimitResponse(limit)

    const pages = await requestBackfill(accountId)
    if (pages === 0) return NextResponse.json({ error: t('noPages') }, { status: 409 })
    after(async () => {
      try {
        await runLeadsReconcile({ accountId, limit: 10 })
      } catch (err) {
        console.error('[meta-leads] backfill failed:', err instanceof Error ? err.message : err)
      }
    })
    return NextResponse.json({ accepted: true, pages }, { status: 202 })
  } catch (err) {
    return metaErrorResponse(err, 'leads backfill POST')
  }
}
