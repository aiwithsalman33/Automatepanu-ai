import { describe, expect, it } from 'vitest'
import { explainMetaAdsError } from './errors'
import { MetaApiError } from './graph'

const metaErr = (code: number, message: string, extra: { subcode?: number; httpStatus?: number } = {}) =>
  new MetaApiError(message, {
    code,
    subcode: extra.subcode ?? null,
    httpStatus: extra.httpStatus ?? 400,
    fbtraceId: 'trace-1',
  })

describe('explainMetaAdsError', () => {
  it('maps expired / revoked tokens to token_invalid', () => {
    for (const code of [190, 102, 463, 467]) {
      expect(explainMetaAdsError(metaErr(code, 'Error validating access token')).kind).toBe('token_invalid')
    }
  })

  it('maps an app secret from another app to token_invalid, not an outage', () => {
    const why = explainMetaAdsError(metaErr(100, 'Invalid appsecret_proof provided in the API argument'))
    expect(why).toMatchObject({ kind: 'token_invalid', httpStatus: 400 })
  })

  it('maps throttling codes to rate_limited with 429', () => {
    const why = explainMetaAdsError(metaErr(17, 'User request limit reached'))
    expect(why).toMatchObject({ kind: 'rate_limited', httpStatus: 429 })
    expect(explainMetaAdsError(metaErr(80004, 'too many calls to this ad-account')).kind).toBe('rate_limited')
  })

  it('recognises a missing Leads Access Manager grant', () => {
    const why = explainMetaAdsError(
      metaErr(200, 'The user does not have leads access. Ask an admin to use the Leads Access Manager.'),
    )
    expect(why.kind).toBe('lead_access')
    expect(why.key).toBe('lead_access')
  })

  it('tells a missing Page task apart from a missing permission', () => {
    expect(explainMetaAdsError(metaErr(200, 'Requires pages_manage_ads permission and ADVERTISE task')).kind).toBe(
      'page_task',
    )
    expect(explainMetaAdsError(metaErr(10, 'Requires business_management permission')).kind).toBe('missing_permission')
    expect(explainMetaAdsError(metaErr(294, 'Managing advertisements requires the extended permission')).kind).toBe(
      'page_task',
    )
  })

  it('maps unknown objects and Meta outages', () => {
    expect(explainMetaAdsError(metaErr(100, 'Unsupported get request', { subcode: 33 })).kind).toBe('not_found')
    expect(explainMetaAdsError(metaErr(1, 'An unknown error occurred', { httpStatus: 500 }))).toMatchObject({
      kind: 'meta_unavailable',
      httpStatus: 502,
    })
    expect(explainMetaAdsError(metaErr(2, 'Service temporarily unavailable')).kind).toBe('meta_unavailable')
  })

  it('keeps Meta’s text and trace id for support and falls back to unknown', () => {
    const why = explainMetaAdsError(metaErr(9999, 'Something odd'))
    expect(why).toMatchObject({ kind: 'unknown', detail: expect.stringContaining('Something odd'), fbtraceId: 'trace-1' })
    expect(explainMetaAdsError(new Error('boom')).detail).toContain('boom')
    expect(explainMetaAdsError(undefined).kind).toBe('unknown')
  })
})
