import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import { MetaConnectionMissingError, type ConnectionView } from './connection'
import { explainMetaAdsError } from './errors'
import { MetaApiError } from './graph'

const t = getT('Api.meta')

/**
 * Map any error thrown inside a Meta route to a JSON response. Meta's
 * own text and fbtrace_id ride along under `meta` for support; tokens
 * never appear in messages (graphFetch never puts them there).
 */
export function metaErrorResponse(err: unknown, logLabel: string): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
  if (err instanceof MetaConnectionMissingError) {
    return NextResponse.json({ error: t('notConnected') }, { status: 409 })
  }
  if (err instanceof MetaApiError) {
    const why = explainMetaAdsError(err)
    // Meta's own words for whoever reads the server logs. Never the token.
    console.warn(`[meta] ${logLabel}: ${why.kind} (#${why.code ?? '?'}/${why.subcode ?? '-'}) ${why.detail.slice(0, 300)}`)
    return NextResponse.json(
      {
        error: t(`errors.${why.key}`),
        meta: { kind: why.kind, code: why.code, subcode: why.subcode, fbtrace_id: why.fbtraceId, detail: why.detail },
      },
      { status: why.httpStatus },
    )
  }
  console.error(`[meta] ${logLabel}:`, err instanceof Error ? err.message : err)
  return NextResponse.json({ error: t('unexpected') }, { status: 500 })
}

export function crossOriginRefused(): NextResponse {
  return NextResponse.json({ error: 'Cross-origin request refused' }, { status: 403 })
}

/**
 * The connection view as a route returns it: the webhook verify token
 * only for people who manage the connection.
 */
export function viewFor(view: ConnectionView, canManage: boolean): ConnectionView & { canManage: boolean } {
  return { ...view, webhookVerifyToken: canManage ? view.webhookVerifyToken : null, canManage }
}

/** Meta access tokens: long, no whitespace (EAA… for user/system user tokens). */
const TOKEN_RE = /^[A-Za-z0-9_\-.|]{20,1024}$/
/** A Meta app secret: 32 hex characters. */
const APP_SECRET_RE = /^[a-f0-9]{32}$/i

export type ConnectBody =
  | { accessToken: string; appSecret: string | null }
  | { error: 'tokenInvalidFormat' | 'appSecretInvalidFormat' }

/** Validate POST /api/meta/connection's body. Error values are keys under Api.meta. */
export function parseConnectBody(body: unknown): ConnectBody {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const accessToken = typeof b.accessToken === 'string' ? b.accessToken.trim() : ''
  if (!TOKEN_RE.test(accessToken)) return { error: 'tokenInvalidFormat' }
  const rawSecret = typeof b.appSecret === 'string' ? b.appSecret.trim() : ''
  if (rawSecret && !APP_SECRET_RE.test(rawSecret)) return { error: 'appSecretInvalidFormat' }
  return { accessToken, appSecret: rawSecret || null }
}
