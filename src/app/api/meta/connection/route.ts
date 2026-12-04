import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { connectWithToken, disconnect, getConnectionView } from '@/lib/meta/connection'
import { canEditSettings } from '@/lib/auth/roles'
import { crossOriginRefused, metaErrorResponse, parseConnectBody, viewFor } from '@/lib/meta/route-helpers'

const t = getT('Api.meta')

/**
 * GET /api/meta/connection — connection state for Settings → Meta Ads &
 * Leads. Any member may look; tokens and the app secret are never part of
 * the response, and the webhook verify token only goes to owners/admins.
 */
export async function GET() {
  try {
    const { accountId, role } = await getCurrentAccount()
    const view = await getConnectionView(accountId)
    return NextResponse.json(viewFor(view, canEditSettings(role)), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (err) {
    return metaErrorResponse(err, 'connection GET')
  }
}

/**
 * POST /api/meta/connection  { accessToken, appSecret? } — owner/admin.
 *
 * Connects (or reconnects) with an access token pasted from the
 * workspace's own Meta app, and optionally that app's secret. The token is
 * checked with Meta, the business, ad accounts and Pages it can see are
 * listed, and everything is stored encrypted. Nothing is selected yet: the
 * response carries the discovered assets for the picker.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-admin:${userId}`, RATE_LIMITS.metaAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const parsed = parseConnectBody(await request.json().catch(() => null))
    if ('error' in parsed) return NextResponse.json({ error: t(parsed.error) }, { status: 400 })

    await connectWithToken({ accountId, userId, ...parsed })
    const view = await getConnectionView(accountId)
    return NextResponse.json(viewFor(view, true))
  } catch (err) {
    return metaErrorResponse(err, 'connection POST')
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
