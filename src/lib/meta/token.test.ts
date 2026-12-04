import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MetaApiError } from './graph'
import { debugToken, getGrantedScopes, inspectToken, tokenAuth } from './token'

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
const SECRET = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('tokenAuth', () => {
  it('adds appsecret_proof only with the account’s own secret', () => {
    expect(tokenAuth('tok')).toEqual({ accessToken: 'tok' })
    expect(tokenAuth('tok', null)).toEqual({ accessToken: 'tok' })
    expect(tokenAuth('tok', SECRET)).toEqual({ accessToken: 'tok', appSecretProof: SECRET })
  })
})

describe('getGrantedScopes', () => {
  it('keeps only granted permissions', async () => {
    stubFetch(() =>
      json({
        data: [
          { permission: 'ads_read', status: 'granted' },
          { permission: 'leads_retrieval', status: 'declined' },
          { permission: 'pages_show_list', status: 'granted' },
        ],
      }),
    )
    expect(await getGrantedScopes('tok')).toEqual(['ads_read', 'pages_show_list'])
  })
})

describe('inspectToken', () => {
  it('without an app secret: /me, /app and /me/permissions with the token, no proof, no expiry', async () => {
    vi.stubEnv('META_APP_SECRET', 'server-secret')
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/me')) return json({ id: 'u-1', name: 'Priya' })
      if (url.pathname.endsWith('/app')) return json({ id: '555' })
      if (url.pathname.endsWith('/me/permissions')) return json({ data: [{ permission: 'ads_read', status: 'granted' }] })
      throw new Error(`unexpected ${url}`)
    })
    const info = await inspectToken('EAAuser')
    expect(info).toEqual({ me: { id: 'u-1', name: 'Priya' }, appId: '555', tokenType: 'user', expiresAt: null, scopes: ['ads_read'] })
    // /me asks only for id,name; client_business_id goes in its own call.
    const fieldsAsked = calls.filter((c) => c.url.pathname.endsWith('/me')).map((c) => c.url.searchParams.get('fields'))
    expect(fieldsAsked).toEqual(['id,name', 'client_business_id'])
    expect(calls.every((c) => authHeader(c) === 'Bearer EAAuser')).toBe(true)
    // Never signed with the server's own WhatsApp app secret.
    expect(calls.some((c) => c.url.searchParams.has('appsecret_proof'))).toBe(false)
    expect(calls.some((c) => c.url.pathname.endsWith('/debug_token'))).toBe(false)
  })

  it('with an app secret: signs every call and reads type, scopes and expiry from /debug_token', async () => {
    const expires = Math.floor(Date.parse('2027-02-01T00:00:00Z') / 1000)
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/debug_token')) {
        return json({ data: { is_valid: true, type: 'SYSTEM_USER', scopes: ['ads_read', 'leads_retrieval'], expires_at: expires } })
      }
      if (url.pathname.endsWith('/me')) return json({ id: 'su-1', name: 'CRM integration' })
      if (url.pathname.endsWith('/app')) return json({ id: '555' })
      return json({ data: [] })
    })
    const info = await inspectToken('EAAsystem', SECRET)
    expect(info).toMatchObject({ appId: '555', tokenType: 'system_user', scopes: ['ads_read', 'leads_retrieval'] })
    expect(info.expiresAt?.toISOString()).toBe('2027-02-01T00:00:00.000Z')
    const proof = crypto.createHmac('sha256', SECRET).update('EAAsystem').digest('hex')
    const me = calls.find((c) => c.url.pathname.endsWith('/me'))!
    expect(me.url.searchParams.get('appsecret_proof')).toBe(proof)
    const debug = calls.find((c) => c.url.pathname.endsWith('/debug_token'))!
    expect(authHeader(debug)).toBe(`Bearer 555|${SECRET}`)
    expect(debug.url.searchParams.get('input_token')).toBe('EAAsystem')
  })

  it('accepts a user or ordinary system-user token that may not read client_business_id', async () => {
    stubFetch((url) => {
      if (url.pathname.endsWith('/me') && url.searchParams.get('fields') === 'client_business_id') {
        return json({ error: { message: '(#190) The client_business_id field can only be accessed using a Business Integration System User access token.', code: 190, type: 'OAuthException' } }, 400)
      }
      if (url.pathname.endsWith('/me')) return json({ id: 'su-2', name: 'CRM' })
      if (url.pathname.endsWith('/app')) return json({ id: '555' })
      return json({ data: [] })
    })
    const info = await inspectToken('EAAsystem')
    expect(info.me).toEqual({ id: 'su-2', name: 'CRM' })
    expect(info.tokenType).toBe('user')
  })

  it('marks a Business Integration System User token and keeps its business', async () => {
    stubFetch((url) => {
      if (url.pathname.endsWith('/me') && url.searchParams.get('fields') === 'client_business_id') return json({ client_business_id: 'biz-9', id: 'su-3' })
      if (url.pathname.endsWith('/me')) return json({ id: 'su-3', name: 'CRM' })
      if (url.pathname.endsWith('/app')) return json({ id: '555' })
      return json({ data: [] })
    })
    const info = await inspectToken('EAAbisu')
    expect(info.me.client_business_id).toBe('biz-9')
    expect(info.tokenType).toBe('system_user')
  })

  it('throws when Meta rejects the token', async () => {
    stubFetch(() => json({ error: { message: 'Invalid OAuth access token.', code: 190, type: 'OAuthException' } }, 400))
    await expect(inspectToken('EAAbad')).rejects.toBeInstanceOf(MetaApiError)
  })
})

describe('debugToken', () => {
  it('treats an empty answer as invalid', async () => {
    stubFetch(() => json({}))
    expect(await debugToken({ inputToken: 't', appId: '1', appSecret: 's' })).toEqual({ is_valid: false })
  })
})
