import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  completeLogin: vi.fn(),
  debugToken: vi.fn(),
  getBusiness: vi.fn(),
  listBusinesses: vi.fn(),
  listAdAccounts: vi.fn(),
  listPages: vi.fn(),
  saveConnection: vi.fn(),
  getConnectionView: vi.fn(),
}))

vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}))
vi.mock('@/lib/meta/oauth', () => ({ completeLogin: h.completeLogin, debugToken: h.debugToken }))
vi.mock('@/lib/meta/assets', () => ({
  getBusiness: h.getBusiness,
  listBusinesses: h.listBusinesses,
  listAdAccounts: h.listAdAccounts,
  listPages: h.listPages,
}))
vi.mock('@/lib/meta/connection', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/meta/connection')>()),
  saveConnection: h.saveConnection,
  getConnectionView: h.getConnectionView,
}))

import { ForbiddenError } from '@/lib/auth/account'
import { MetaApiError } from '@/lib/meta/graph'
import { POST } from './route'

function post(body: unknown, origin = 'http://app.test') {
  return new Request('http://app.test/api/meta/oauth/callback', {
    method: 'POST',
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const SECRET_TOKEN = 'EAAG-super-secret-token'

beforeEach(() => {
  vi.stubEnv('META_APP_ID', '123')
  vi.stubEnv('META_LOGIN_CONFIG_ID', '456')
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'owner' }))
  h.completeLogin.mockResolvedValue({
    accessToken: SECRET_TOKEN,
    tokenType: 'system_user',
    expiresAt: null,
    me: { id: 'su-1', name: 'Integration', client_business_id: 'biz-1' },
  })
  h.debugToken.mockResolvedValue({ is_valid: true, scopes: ['ads_read', 'leads_retrieval'] })
  h.getBusiness.mockResolvedValue({ id: 'biz-1', name: 'Acme' })
  h.listAdAccounts.mockResolvedValue([{ id: 'act_1' }])
  h.listPages.mockResolvedValue([{ id: '10', access_token: 'PAGE-TOKEN' }])
  h.saveConnection.mockResolvedValue('conn-1')
  h.getConnectionView.mockResolvedValue({ status: 'pending', adAccounts: [{ ad_account_id: 'act_1' }], pages: [] })
})

describe('POST /api/meta/oauth/callback', () => {
  it('refuses cross-origin posts', async () => {
    expect((await POST(post({ code: 'c' }, 'https://evil.test'))).status).toBe(403)
    expect(h.completeLogin).not.toHaveBeenCalled()
  })

  it('requires admin', async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await POST(post({ code: 'c' }))).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('admin')
    expect(h.completeLogin).not.toHaveBeenCalled()
  })

  it('503s when the Meta app is not configured', async () => {
    vi.stubEnv('META_LOGIN_CONFIG_ID', '')
    expect((await POST(post({ code: 'c' }))).status).toBe(503)
  })

  it('400s without a code', async () => {
    expect((await POST(post({}))).status).toBe(400)
    expect((await POST(post({ code: 'x'.repeat(3000) }))).status).toBe(400)
  })

  it('exchanges the code, stores the system user token for the client business, and never returns tokens', async () => {
    const res = await POST(post({ code: ' CODE ' }))
    expect(res.status).toBe(200)
    expect(h.completeLogin).toHaveBeenCalledWith(expect.objectContaining({ code: 'CODE', appId: '123' }))
    expect(h.listAdAccounts).toHaveBeenCalledWith(expect.objectContaining({ businessIds: ['biz-1'] }))
    expect(h.saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        accessToken: SECRET_TOKEN,
        tokenType: 'system_user',
        scopes: ['ads_read', 'leads_retrieval'],
        business: { id: 'biz-1', name: 'Acme' },
      }),
    )
    const text = await res.text()
    expect(text).not.toContain(SECRET_TOKEN)
    expect(text).not.toContain('PAGE-TOKEN')
    expect(JSON.parse(text)).toMatchObject({ status: 'pending', canManage: true, login: { appId: '123' } })
  })

  it('falls back to /me/businesses for a plain user token', async () => {
    h.completeLogin.mockResolvedValueOnce({ accessToken: 't', tokenType: 'user', expiresAt: null, me: { id: 'u' } })
    h.listBusinesses.mockResolvedValueOnce([{ id: 'b1', name: 'One' }, { id: 'b2' }])
    await POST(post({ code: 'c' }))
    expect(h.listAdAccounts).toHaveBeenCalledWith(expect.objectContaining({ businessIds: ['b1', 'b2'] }))
    expect(h.saveConnection).toHaveBeenCalledWith(expect.objectContaining({ business: { id: 'b1', name: 'One' } }))
  })

  it('explains a Meta failure without leaking anything', async () => {
    h.completeLogin.mockRejectedValueOnce(new MetaApiError('Invalid verification code format.', { code: 100, httpStatus: 400 }))
    const res = await POST(post({ code: 'c' }))
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.error).toEqual(expect.any(String))
    expect(body.meta).toMatchObject({ kind: 'unknown', code: 100 })
    expect(h.saveConnection).not.toHaveBeenCalled()
  })
})
