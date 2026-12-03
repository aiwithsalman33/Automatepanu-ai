import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import { MetaConnectionMissingError } from './connection'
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
