import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  getCurrentAccount: vi.fn(),
  requireRole: vi.fn(),
  getConnectionView: vi.fn(),
  disconnect: vi.fn(),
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
}))

import { ForbiddenError } from '@/lib/auth/account'
import { DELETE, GET } from './route'

const VIEW = { status: 'connected', adAccounts: [], pages: [] }

function del(origin: string | null = 'http://app.test') {
  const headers: Record<string, string> = { host: 'app.test' }
  if (origin) headers.origin = origin
  return new Request('http://app.test/api/meta/connection', { method: 'DELETE', headers })
}

beforeEach(() => {
  vi.stubEnv('META_APP_ID', '123')
  vi.stubEnv('META_LOGIN_CONFIG_ID', '456')
  h.getCurrentAccount.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: h.role }))
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'admin' }))
  h.getConnectionView.mockResolvedValue(VIEW)
  h.disconnect.mockResolvedValue({ unsubscribeFailures: 0 })
})

describe('GET /api/meta/connection', () => {
  it('returns the view, the public login config and canManage for admins', async () => {
    h.role = 'admin'
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('no-store')
    const body = await res.json()
    expect(body).toMatchObject({ ...VIEW, canManage: true, login: { appId: '123', configId: '456' } })
    expect(h.getConnectionView).toHaveBeenCalledWith('acc-1')
  })

  it('lets agents and viewers look but not manage', async () => {
    for (const role of ['agent', 'viewer']) {
      h.role = role
      const body = await (await GET()).json()
      expect(body.canManage).toBe(false)
    }
  })

  it('omits the login config when the server is not set up', async () => {
    vi.stubEnv('META_LOGIN_CONFIG_ID', '')
    expect((await (await GET()).json()).login).toBeNull()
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
