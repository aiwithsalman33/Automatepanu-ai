import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  getCurrentAccount: vi.fn(),
  requireRole: vi.fn(),
  getConnectionView: vi.fn(),
  disconnect: vi.fn(),
  connectWithToken: vi.fn(),
}))

vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))
vi.mock('@/lib/meta/connection', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/meta/connection')>()),
  getConnectionView: h.getConnectionView,
  disconnect: h.disconnect,
  connectWithToken: h.connectWithToken,
}))

import { ForbiddenError } from '@/lib/auth/account'
import { MetaApiError } from '@/lib/meta/graph'
import { DELETE, GET, POST } from './route'

const VERIFY = 'f'.repeat(48)
const VIEW = { status: 'connected', adAccounts: [], pages: [], hasAppSecret: true, webhookVerifyToken: VERIFY }
const SECRET = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'

function post(body: unknown, origin = 'http://app.test') {
  return new Request('http://app.test/api/meta/connection', {
    method: 'POST',
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function del(origin: string | null = 'http://app.test') {
  const headers: Record<string, string> = { host: 'app.test' }
  if (origin) headers.origin = origin
  return new Request('http://app.test/api/meta/connection', { method: 'DELETE', headers })
}

beforeEach(() => {
  h.getCurrentAccount.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: h.role }))
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'admin' }))
  h.getConnectionView.mockResolvedValue(VIEW)
  h.disconnect.mockResolvedValue({ unsubscribeFailures: 0 })
  h.connectWithToken.mockReset().mockResolvedValue('conn-1')
})

describe('GET /api/meta/connection', () => {
  it('returns the view, the verify token and canManage for admins', async () => {
    h.role = 'admin'
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ ...VIEW, canManage: true, webhookVerifyToken: VERIFY })
    expect(h.getConnectionView).toHaveBeenCalledWith('acc-1')
  })

  it('lets agents and viewers look, without the verify token', async () => {
    for (const role of ['agent', 'viewer']) {
      h.role = role
      const body = await (await GET()).json()
      expect(body.canManage).toBe(false)
      expect(body.webhookVerifyToken).toBeNull()
    }
  })
})

describe('POST /api/meta/connection', () => {
  it('refuses cross-origin requests and non-admins', async () => {
    expect((await POST(post({ accessToken: 'EAA' + 'x'.repeat(40) }, 'https://evil.test'))).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await POST(post({ accessToken: 'EAA' + 'x'.repeat(40) }))).status).toBe(403)
    expect(h.connectWithToken).not.toHaveBeenCalled()
  })

  it('validates the token and the optional app secret', async () => {
    expect((await POST(post({}))).status).toBe(400)
    expect((await POST(post({ accessToken: 'short' }))).status).toBe(400)
    expect((await POST(post({ accessToken: 'EAA has spaces in it, clearly not a token' }))).status).toBe(400)
    expect((await POST(post({ accessToken: 'EAA' + 'x'.repeat(40), appSecret: 'not-a-secret' }))).status).toBe(400)
    expect(h.connectWithToken).not.toHaveBeenCalled()
  })

  it('connects the caller’s own account and returns the view', async () => {
    const res = await POST(post({ accessToken: `  EAA${'x'.repeat(40)}  `, appSecret: SECRET }))
    expect(res.status).toBe(200)
    expect(h.connectWithToken).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc-1', accessToken: `EAA${'x'.repeat(40)}`, appSecret: SECRET }),
    )
    const body = await res.json()
    expect(body).toMatchObject({ canManage: true, webhookVerifyToken: VERIFY })
    expect(JSON.stringify(body)).not.toContain(SECRET)
  })

  it('treats an empty app secret as none', async () => {
    await POST(post({ accessToken: 'EAA' + 'x'.repeat(40), appSecret: '  ' }))
    expect(h.connectWithToken).toHaveBeenCalledWith(expect.objectContaining({ appSecret: null }))
  })

  it('explains a token Meta rejects', async () => {
    h.connectWithToken.mockRejectedValueOnce(new MetaApiError('Invalid OAuth access token', { code: 190, httpStatus: 400 }))
    const res = await POST(post({ accessToken: 'EAA' + 'x'.repeat(40) }))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await res.json()).error).toMatch(/doesn’t accept this token/)
  })
})

describe('DELETE /api/meta/connection', () => {
  it('refuses cross-origin requests before touching anything', async () => {
    expect((await DELETE(del('https://evil.test'))).status).toBe(403)
    expect((await DELETE(del(null))).status).toBe(403)
    expect(h.requireRole).not.toHaveBeenCalled()
    expect(h.disconnect).not.toHaveBeenCalled()
  })

  it('requires admin', async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    const res = await DELETE(del())
    expect(res.status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('admin')
    expect(h.disconnect).not.toHaveBeenCalled()
  })

  it('disconnects the caller’s own account', async () => {
    const res = await DELETE(del())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, unsubscribeFailures: 0 })
    expect(h.disconnect).toHaveBeenCalledWith('acc-1')
  })
})
