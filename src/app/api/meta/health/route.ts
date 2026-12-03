import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { checkHealth } from '@/lib/meta/connection'
import { metaErrorResponse } from '@/lib/meta/route-helpers'

/**
 * GET /api/meta/health — is the Meta connection usable right now?
 * Checks the token (/debug_token), the granted permissions and every
 * selected Page's leadgen subscription. Any member may look (the
 * dashboard setup checklist shows it); cached privately for 5 minutes.
 */
export async function GET() {
  try {
    const { accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`meta-read:${userId}`, RATE_LIMITS.metaRead)
    if (!limit.success) return rateLimitResponse(limit)
    const health = await checkHealth(accountId)
    return NextResponse.json(health, { headers: { 'Cache-Control': 'private, max-age=300' } })
  } catch (err) {
    return metaErrorResponse(err, 'health GET')
  }
}
