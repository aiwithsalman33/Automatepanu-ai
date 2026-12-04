import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_META_GRAPH_VERSION,
  META_GRAPH_BASE,
  MetaApiError,
  backoffMs,
  computeAppSecretProof,
  graphFetch,
  graphFetchResult,
  graphPaginate,
  graphRequest,
  graphUrl,
  isMetaRateLimitCode,
  metaErrorFromBody,
  parseGraphUsage,
  resolveGraphVersion,
} from './graph'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

const noSleep = vi.fn(async () => {})

/** Await a promise that must reject and return its MetaApiError. */
async function rejection(p: Promise<unknown>): Promise<MetaApiError> {
  try {
    await p
  } catch (e) {
    return e as MetaApiError
  }
  throw new Error('expected the promise to reject')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  noSleep.mockClear()
})

describe('resolveGraphVersion', () => {
  it('defaults to v27.0', () => {
    expect(DEFAULT_META_GRAPH_VERSION).toBe('v27.0')
    expect(resolveGraphVersion(undefined)).toBe('v27.0')
    expect(resolveGraphVersion('')).toBe('v27.0')
  })
  it('accepts a well-formed override', () => {
    expect(resolveGraphVersion('v28.0')).toBe('v28.0')
    expect(resolveGraphVersion(' v26.0 ')).toBe('v26.0')
  })
  it('ignores malformed values instead of building broken URLs', () => {
    expect(resolveGraphVersion('27.0')).toBe('v27.0')
    expect(resolveGraphVersion('v27')).toBe('v27.0')
    expect(resolveGraphVersion('latest')).toBe('v27.0')
  })
  it('builds the base URL from the version', () => {
    expect(META_GRAPH_BASE).toBe('https://graph.facebook.com/v27.0')
  })
})

describe('graphUrl', () => {
  it('joins a relative path onto the versioned base', () => {
    expect(graphUrl('/me/accounts').toString()).toBe('https://graph.facebook.com/v27.0/me/accounts')
    expect(graphUrl('act_1/insights').toString()).toBe('https://graph.facebook.com/v27.0/act_1/insights')
  })
  it('serialises arrays as comma lists and objects as JSON', () => {
    const url = graphUrl('act_1/insights', {
      fields: ['spend', 'clicks'],
      time_range: { since: '2026-01-01', until: '2026-01-31' },
      limit: 50,
      skip: undefined,
      nothing: null,
    })
    expect(url.searchParams.get('fields')).toBe('spend,clicks')
    expect(JSON.parse(url.searchParams.get('time_range')!)).toEqual({ since: '2026-01-01', until: '2026-01-31' })
    expect(url.searchParams.get('limit')).toBe('50')
    expect(url.searchParams.has('skip')).toBe(false)
    expect(url.searchParams.has('nothing')).toBe(false)
  })
  it('serialises a list of objects (Lead Ads filtering) as JSON, not "[object Object]"', () => {
    const url = graphUrl('123/leads', {
      filtering: [{ field: 'time_created', operator: 'GREATER_THAN', value: 1764700000 }],
    })
    expect(url.searchParams.get('filtering')).not.toContain('[object Object]')
    expect(JSON.parse(url.searchParams.get('filtering')!)).toEqual([
      { field: 'time_created', operator: 'GREATER_THAN', value: 1764700000 },
    ])
  })
  it('accepts absolute Graph URLs (paging.next)', () => {
    const next = 'https://graph.facebook.com/v27.0/123/leads?after=abc'
    expect(graphUrl(next).toString()).toBe(next)
  })
  it('refuses to send a token to any other host', () => {
    expect(() => graphUrl('https://evil.example.com/v27.0/me')).toThrow(/non-Graph/)
    expect(() => graphUrl('http://graph.facebook.com/v27.0/me')).toThrow(/non-Graph/)
  })
})

describe('appsecret_proof', () => {
  it('matches HMAC-SHA256(token, secret) as computed by node:crypto', async () => {
    const expected = crypto.createHmac('sha256', 'sekret').update('tok-123').digest('hex')
    await expect(computeAppSecretProof('tok-123', 'sekret')).resolves.toBe(expected)
  })
  it('is added to the query only when asked for', async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => json({ id: '1' }))
    vi.stubGlobal('fetch', fetchMock)
    await graphFetch('me', { accessToken: 'tok' })
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.has('appsecret_proof')).toBe(false)

    await graphFetch('me', { accessToken: 'tok', appSecretProof: 'sekret' })
    const proof = new URL(fetchMock.mock.calls[1][0]).searchParams.get('appsecret_proof')
    expect(proof).toBe(crypto.createHmac('sha256', 'sekret').update('tok').digest('hex'))
  })
  it('never falls back to a server-wide secret', async () => {
    vi.stubEnv('META_APP_SECRET', 'server-secret')
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => json({ id: '1' }))
    vi.stubGlobal('fetch', fetchMock)
    await graphFetch('me', { accessToken: 'tok', appSecretProof: '' })
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.has('appsecret_proof')).toBe(false)
  })
})

describe('graphFetch', () => {
  it('sends a Bearer header and a JSON body, and parses the reply', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => json({ ok: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    const data = await graphFetch<{ ok: number }>('pn/messages', {
      method: 'POST',
      accessToken: 'tok',
      json: { a: 1 },
    })
    expect(data).toEqual({ ok: 1 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://graph.facebook.com/v27.0/pn/messages')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(String(init.body))).toEqual({ a: 1 })
  })

  it('can put the token in the query string instead', async () => {
    const fetchMock = vi.fn(async () => json({ id: 'upload:1' }))
    vi.stubGlobal('fetch', fetchMock)
    await graphFetch('app/uploads', { method: 'POST', accessToken: 'tok', tokenInQuery: true })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(new URL(url).searchParams.get('access_token')).toBe('tok')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
  })

  it('throws a MetaApiError carrying the whole envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              message: 'Invalid OAuth access token.',
              code: 190,
              error_subcode: 463,
              type: 'OAuthException',
              fbtrace_id: 'TRACE',
              error_user_msg: 'Session expired',
              error_data: { details: 'more' },
            },
          },
          401,
        ),
      ),
    )
    const err = await rejection(graphFetch('me', { accessToken: 'tok' }))
    expect(err).toBeInstanceOf(MetaApiError)
    expect(err).toMatchObject({
      message: 'Invalid OAuth access token.',
      code: 190,
      subcode: 463,
      type: 'OAuthException',
      fbtraceId: 'TRACE',
      httpStatus: 401,
      details: 'more',
      userMessage: 'Session expired',
    })
    expect(err.isAuthError).toBe(true)
  })

  it('falls back to "<prefix>: <status>" when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 400 })))
    await expect(graphFetch('me', { errorMessage: 'Media fetch failed' })).rejects.toThrow('Media fetch failed: 400')
  })

  it('treats an empty 200 body as {}', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await expect(graphFetch('x', { method: 'DELETE' })).resolves.toEqual({})
  })
})

describe('retries', () => {
  it('retries a GET on 5xx and returns the eventual success', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { message: 'boom', code: 1 } }, 500))
      .mockResolvedValueOnce(json({ id: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('me', { sleep: noSleep })).resolves.toEqual({ id: 'ok' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(noSleep).toHaveBeenCalledTimes(1)
  })

  it('never retries a POST on 5xx — the send may already have happened', async () => {
    const fetchMock = vi.fn(async () => json({ error: { message: 'boom' } }, 502))
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('pn/messages', { method: 'POST', json: {}, sleep: noSleep })).rejects.toThrow('boom')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a POST on a rate-limit code, since Meta did not act on it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { message: 'Too many calls', code: 80004 } }, 400))
      .mockResolvedValueOnce(json({ success: true }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('page/subscribed_apps', { method: 'POST', sleep: noSleep })).resolves.toEqual({
      success: true,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after the attempt budget and throws the last error', async () => {
    const fetchMock = vi.fn(async () => json({ error: { message: 'limit', code: 17 } }, 400))
    vi.stubGlobal('fetch', fetchMock)
    const err = await rejection(graphFetch('me', { attempts: 3, sleep: noSleep }))
    expect(err).toBeInstanceOf(MetaApiError)
    expect(err.isRateLimited).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not sleep for longer than maxRetryWaitMs when Meta says to back off for minutes', async () => {
    const buc = JSON.stringify({ '123': [{ type: 'ads_insights', call_count: 100, estimated_time_to_regain_access: 30 }] })
    const fetchMock = vi.fn(async () =>
      json({ error: { message: 'throttled', code: 80000 } }, 400, { 'x-business-use-case-usage': buc }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('act_1/insights', { sleep: noSleep })).rejects.toThrow('throttled')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(noSleep).not.toHaveBeenCalled()
  })

  it('does not retry ordinary 4xx errors', async () => {
    const fetchMock = vi.fn(async () => json({ error: { message: 'bad param', code: 100 } }, 400))
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('me', { sleep: noSleep })).rejects.toThrow('bad param')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a GET after a network error', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json({}))
    vi.stubGlobal('fetch', fetchMock)
    await expect(graphFetch('me', { sleep: noSleep })).resolves.toEqual({})
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('graphRequest hands back the failed response for callers that inspect it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: 'gone' } }, 404)))
    const res = await graphRequest('tmpl', { method: 'DELETE', sleep: noSleep })
    expect(res.status).toBe(404)
  })

  it('backoff grows and stays capped', () => {
    expect(backoffMs(0, () => 0)).toBe(500)
    expect(backoffMs(0, () => 1)).toBe(1000)
    expect(backoffMs(3, () => 1)).toBe(8000)
    expect(backoffMs(20, () => 1)).toBe(30000)
  })
})

describe('isMetaRateLimitCode', () => {
  it.each([4, 17, 32, 613, 80000, 80004, 80014])('%i is a rate limit', (code) => {
    expect(isMetaRateLimitCode(code)).toBe(true)
  })
  it.each([1, 2, 100, 190, 80015, 131056, null, undefined])('%s is not', (code) => {
    expect(isMetaRateLimitCode(code as number | null)).toBe(false)
  })
})

describe('parseGraphUsage', () => {
  it('reports the highest utilisation and regain time across headers', () => {
    const headers = new Headers({
      'x-app-usage': JSON.stringify({ call_count: 12, total_cputime: 3, total_time: 4 }),
      'x-business-use-case-usage': JSON.stringify({
        '1': [{ type: 'ads_management', call_count: 40, total_cputime: 5, total_time: 6, estimated_time_to_regain_access: 0 }],
        '2': [{ type: 'ads_insights', call_count: 91, total_cputime: 1, total_time: 1, estimated_time_to_regain_access: 7 }],
      }),
      'x-fb-ads-insights-throttle': JSON.stringify({ app_id_util_pct: 55.5, acc_id_util_pct: 20 }),
    })
    expect(parseGraphUsage(headers)).toEqual({ maxUtilPct: 91, regainAccessMinutes: 7 })
  })
  it('ignores missing or garbled headers', () => {
    expect(parseGraphUsage(new Headers({ 'x-app-usage': 'nope' }))).toEqual({ maxUtilPct: 0, regainAccessMinutes: 0 })
  })
})

describe('graphPaginate', () => {
  it('follows paging.next and only sends the query on the first page', async () => {
    const next = 'https://graph.facebook.com/v27.0/waba/phone_numbers?after=c1&limit=2'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [{ id: 'a' }, { id: 'b' }], paging: { next } }))
      .mockResolvedValueOnce(json({ data: [{ id: 'c' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const { items, truncated } = await graphPaginate<{ id: string }>('waba/phone_numbers', {
      accessToken: 'tok',
      query: { limit: 2 },
    })
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    expect(truncated).toBe(false)
    expect(fetchMock.mock.calls[1][0]).toBe(next)
  })
  it('reports truncation when it stops at maxPages', async () => {
    const next = 'https://graph.facebook.com/v27.0/x?after=c'
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: [{ id: 1 }], paging: { next } })))
    const { items, truncated } = await graphPaginate('x', { maxPages: 2 })
    expect(items).toHaveLength(2)
    expect(truncated).toBe(true)
  })
})

describe('metaErrorFromBody / graphFetchResult', () => {
  it('parses error_data sent as a JSON string', () => {
    const err = metaErrorFromBody({ error: { message: 'm', error_data: '{"details":"inner"}' } }, 400, 'f')
    expect(err.details).toBe('inner')
  })
  it('exposes usage on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ data: [] }, 200, { 'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 42 }) })),
    )
    const res = await graphFetchResult('act_1/insights')
    expect(res.usage.maxUtilPct).toBe(42)
    expect(res.status).toBe(200)
  })
})
