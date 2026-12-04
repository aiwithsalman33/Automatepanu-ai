/**
 * Turn Marketing / Pages / Lead Ads failures into something a business
 * owner can act on. The keys live under `Api.meta.errors` in the message
 * catalogue. Pure: no I/O.
 */

import type { MetaErrorLike } from '@/lib/whatsapp/meta-error-explain'
import { isMetaRateLimitCode } from './graph'

export type MetaAdsErrorKind =
  | 'token_invalid'
  | 'missing_permission'
  | 'lead_access'
  | 'page_task'
  | 'rate_limited'
  | 'not_found'
  | 'meta_unavailable'
  | 'unknown'

export interface MetaAdsErrorExplanation {
  kind: MetaAdsErrorKind
  /** Key under Api.meta.errors */
  key: MetaAdsErrorKind
  /** Meta's own text, for support. */
  detail: string
  code: number | null
  subcode: number | null
  fbtraceId: string | null
  /** 400 = something the user must fix, 502 = Meta's side, 429 = slow down. */
  httpStatus: 400 | 429 | 502
}

const LEAD_ACCESS_RE = /lead(s)?[ _-]?access|leads access manager|not (been )?(granted|given) (lead|leads)/i
const PAGE_TASK_RE = /advertis|task|pages_manage_ads|page (role|permission)/i

export function explainMetaAdsError(err: unknown): MetaAdsErrorExplanation {
  const e = (err ?? {}) as Partial<MetaErrorLike> & { userMessage?: string | null }
  const code = typeof e.code === 'number' ? e.code : null
  const subcode = typeof e.subcode === 'number' ? e.subcode : null
  const text = [e.message, e.userMessage, e.details].filter(Boolean).join(' — ')
  const base = {
    detail: text || (err instanceof Error ? err.message : String(err ?? '')),
    code,
    subcode,
    fbtraceId: e.fbtraceId ?? null,
  }
  const make = (kind: MetaAdsErrorKind, httpStatus: 400 | 429 | 502): MetaAdsErrorExplanation => ({
    kind,
    key: kind,
    httpStatus,
    ...base,
  })

  if (code === 190 || code === 102 || code === 463 || code === 467) return make('token_invalid', 400)
  // (#100) "Invalid appsecret_proof": the app secret isn't from the token's app.
  if (/appsecret_proof/i.test(text)) return make('token_invalid', 400)
  if (isMetaRateLimitCode(code)) return make('rate_limited', 429)
  if (LEAD_ACCESS_RE.test(text)) return make('lead_access', 400)
  // (#200) / (#10) / (#3) are permission errors; distinguish a missing Page task.
  if (code === 200 || code === 10 || code === 3 || (code !== null && code >= 200 && code < 300)) {
    return make(PAGE_TASK_RE.test(text) ? 'page_task' : 'missing_permission', 400)
  }
  if (code === 100 && subcode === 33) return make('not_found', 400)
  const httpStatus = typeof e.httpStatus === 'number' ? e.httpStatus : null
  if (httpStatus !== null && httpStatus >= 500) return make('meta_unavailable', 502)
  if (code === 1 || code === 2) return make('meta_unavailable', 502)
  return make('unknown', 502)
}
