import { afterEach, describe, expect, it, vi } from 'vitest'
import { completeLogin, debugToken, exchangeCodeForToken } from './oauth'
import { computeAppSecretProof } from './graph'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Call = { url: URL; init: RequestInit }

function stubFetch(handler: (url: URL) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input))
      calls.push({ url, init })
      return handler(url)
    }),
  )
  return calls
}

const authHeader = (c: Call) => new Headers(c.init.headers).get('Authorization')

afterEach(() => {
  vi.unstubAllGlobals()
})

const NOW = new Date('2026-12-01T00:00:00Z')
const creds = { appId: '111', appSecret: 'app-secret' }

describe('exchangeCodeForToken', () => {
  it('exchanges the SDK code without a redirect_uri and does not retry', async () => {
    const calls = stubFetch(() => json({ error: { message: 'boom', code: 1 } }, 500))
    await expect(exchangeCodeForToken({ code: 'CODE', ...creds, now: NOW })).rejects.toThrow()
    expect(calls).toHaveLength(1)
    const q = calls[0].url.searchParams
    expect(calls[0].url.pathname).toMatch(/\/v\d+\.\d+\/oauth\/access_token$/)
    expect(q.get('code')).toBe('CODE')
    expect(q.get('client_id')).toBe('111')
    expect(q.has('redirect_uri')).toBe(false)
  })

  it('records an expiry when Meta gives one', async () => {
    stubFetch(() => json({ access_token: 'T', expires_in: 3600 }))
    const out = await exchangeCodeForToken({ code: 'C', ...creds, now: NOW })
    expect(out).toEqual({ accessToken: 'T', expiresAt: new Date(NOW.getTime() + 3600_000) })
  })
})

describe('completeLogin', () => {
  it('classifies a token with client_business_id as a non-expiring system user token', async () => {
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/oauth/access_token')) return json({ access_token: 'BISU' })
      if (url.pathname.endsWith('/me')) return json({ id: 'su-1', name: 'Integration', client_business_id: 'biz-9' })
      throw new Error(`unexpected ${url}`)
    })
    const out = await completeLogin({ code: 'C', ...creds, now: NOW })
    expect(out).toMatchObject({ accessToken: 'BISU', tokenType: 'system_user', expiresAt: null })
    expect(out.me.client_business_id).toBe('biz-9')
    // /me is signed with appsecret_proof for the new token.
    const me = calls.find((c) => c.url.pathname.endsWith('/me'))!
    expect(me.url.searchParams.get('appsecret_proof')).toBe(await computeAppSecretProof('BISU', 'app-secret'))
    expect(me.url.searchParams.get('fields')).toBe('id,name,client_business_id')
    expect(calls).toHaveLength(2)
  })

  it('upgrades a short-lived user token to a long-lived one', async () => {
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/oauth/access_token')) {
        return url.searchParams.get('grant_type') === 'fb_exchange_token'
          ? json({ access_token: 'LONG', expires_in: 60 * 24 * 3600 })
          : json({ access_token: 'SHORT', expires_in: 3600 })
      }
      return json({ id: 'u-1', name: 'Dev' })
    })
    const out = await completeLogin({ code: 'C', ...creds })
    expect(out.tokenType).toBe('user')
    expect(out.accessToken).toBe('LONG')
    expect(out.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 50 * 24 * 3600_000)
    expect(calls.find((c) => c.url.searchParams.get('grant_type'))!.url.searchParams.get('fb_exchange_token')).toBe(
      'SHORT',
    )
  })
})

describe('debugToken', () => {
  it('uses the app access token and returns data', async () => {
    const calls = stubFetch(() => json({ data: { is_valid: true, scopes: ['ads_read'] } }))
    const info = await debugToken({ inputToken: 'USER', ...creds })
    expect(info).toEqual({ is_valid: true, scopes: ['ads_read'] })
    expect(calls[0].url.searchParams.get('input_token')).toBe('USER')
    expect(authHeader(calls[0])).toBe('Bearer 111|app-secret')
    expect(calls[0].url.searchParams.has('appsecret_proof')).toBe(false)
  })

  it('treats an empty answer as invalid', async () => {
    stubFetch(() => json({}))
    expect(await debugToken({ inputToken: 'X', ...creds })).toEqual({ is_valid: false })
  })
})
