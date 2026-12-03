import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { disconnect, getConnectionView } from '@/lib/meta/connection'
import { metaLoginConfig } from '@/lib/meta/config'
import { canEditSettings } from '@/lib/auth/roles'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

/**
 * GET /api/meta/connection — connection state for Settings → Meta Ads &
 * Leads. Any member may look; tokens are never part of the response.
 * Also returns the public login settings (app id + Login for Business
 * configuration id) the browser needs to open the Facebook dialog, so
 * they are runtime env, not baked into the client bundle.
 */
export async function GET() {
  try {
    const { accountId, role } = await getCurrentAccount()
    const view = await getConnectionView(accountId)
    return NextResponse.json(
      { ...view, login: metaLoginConfig(), canManage: canEditSettings(role) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err) {
    return metaErrorResponse(err, 'connection GET')
  }
}

/**
 * DELETE /api/meta/connection — owner/admin. Unsubscribes the selected
 * Pages from the leadgen webhook, deletes stored tokens and asset rows.
 * Leads and cached insights already imported are kept.
 */
export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-admin:${userId}`, RATE_LIMITS.metaAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const result = await disconnect(accountId)
    return NextResponse.json({ success: true, ...result })
  } catch (err) {
    return metaErrorResponse(err, 'connection DELETE')
  }
}
