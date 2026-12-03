import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { isSameOrigin } from '@/lib/api/same-origin'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { metaAppCredentials, metaLoginConfig } from '@/lib/meta/config'
import { completeLogin, debugToken } from '@/lib/meta/oauth'
import { getBusiness, listAdAccounts, listBusinesses, listPages, type MetaBusiness } from '@/lib/meta/assets'
import { getConnectionView, saveConnection } from '@/lib/meta/connection'
import { crossOriginRefused, metaErrorResponse } from '@/lib/meta/route-helpers'

const t = getT('Api.meta')

/**
 * POST /api/meta/oauth/callback  { code }
 *
 * The Settings page opens Facebook Login for Business with the JS SDK
 * (`FB.login(cb, { config_id, response_type: 'code',
 * override_default_response_type: true })`) and posts the returned code
 * here. We exchange it server-side, read who the token belongs to, list
 * the business, ad accounts and Pages it can see, and store everything
 * (token encrypted). Nothing is selected yet: the response carries the
 * discovered assets for the picker.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return crossOriginRefused()
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`meta-admin:${userId}`, RATE_LIMITS.metaAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const creds = metaAppCredentials()
    if (!creds || !metaLoginConfig()) {
      return NextResponse.json({ error: t('appNotConfigured') }, { status: 503 })
    }

    const body = (await request.json().catch(() => null)) as { code?: unknown } | null
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    if (!code || code.length > 2048) {
      return NextResponse.json({ error: t('missingCode') }, { status: 400 })
    }

    const login = await completeLogin({ code, ...creds })
    const info = await debugToken({ inputToken: login.accessToken, ...creds }).catch(() => null)
    const scopes = info?.scopes ?? []

    let business: MetaBusiness | null = null
    const businessIds: string[] = []
    if (login.me.client_business_id) {
      businessIds.push(login.me.client_business_id)
      business = await getBusiness(login.me.client_business_id, login.accessToken, creds.appSecret).catch(() => ({
        id: login.me.client_business_id!,
      }))
    } else {
      const businesses = await listBusinesses(login.accessToken, creds.appSecret).catch(() => [])
      business = businesses[0] ?? null
      businessIds.push(...businesses.map((b) => b.id))
    }

    const [adAccounts, pages] = await Promise.all([
      listAdAccounts({ accessToken: login.accessToken, appSecret: creds.appSecret, businessIds }),
      listPages(login.accessToken, creds.appSecret),
    ])

    await saveConnection({
      accountId,
      userId,
      accessToken: login.accessToken,
      tokenType: login.tokenType,
      expiresAt: login.expiresAt,
      scopes,
      me: login.me,
      business,
      adAccounts,
      pages,
    })

    const view = await getConnectionView(accountId)
    return NextResponse.json({ ...view, login: metaLoginConfig(), canManage: true })
  } catch (err) {
    return metaErrorResponse(err, 'oauth callback')
  }
}
