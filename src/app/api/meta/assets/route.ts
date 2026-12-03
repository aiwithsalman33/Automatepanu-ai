import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { applySelection, getConnectionView } from '@/lib/meta/connection'
import { metaLoginConfig } from '@/lib/meta/config'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.meta')
const MAX_ASSETS = 200

function idList(value: unknown, re: RegExp): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ASSETS) return null
  const out = new Set<string>()
  for (const v of value) {
    if (typeof v !== 'string' || !re.test(v)) return null
    out.add(v)
  }
  return [...out]
}

/**
 * PUT /api/meta/assets  { adAccountIds: ["act_…"], pageIds: ["…"] }
 *
 * Owner/admin picks which ad accounts to report on and which Pages to
 * capture leads from. Newly picked Pages are subscribed to the leadgen
 * webhook; dropped ones are unsubscribed. Per-Page failures (missing
 * ADVERTISE task, Leads Access Manager, Page already used by another
 * workspace) come back in `pages` with a translated message.
 */
export async function PUT(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-admin:${userId}`, RATE_LIMITS.metaAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { adAccountIds?: unknown; pageIds?: unknown } | null
    const adAccountIds = idList(body?.adAccountIds ?? [], /^act_\d+$/)
    const pageIds = idList(body?.pageIds ?? [], /^\d+$/)
    if (!adAccountIds || !pageIds) {
      return NextResponse.json({ error: t('invalidAssets') }, { status: 400 })
    }

    const result = await applySelection({ accountId, adAccountIds, pageIds })
    const view = await getConnectionView(accountId)
    return NextResponse.json({
      ...view,
      login: metaLoginConfig(),
      canManage: true,
      selection: result.pages.map((p) => ({
        ...p,
        message: p.ok ? null : t(`errors.${p.errorKey ?? 'unknown'}`),
      })),
    })
  } catch (err) {
    return metaErrorResponse(err, 'assets PUT')
  }
}
