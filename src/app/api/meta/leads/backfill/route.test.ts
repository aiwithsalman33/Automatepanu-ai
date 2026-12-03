import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requestBackfill: vi.fn(),
  runLeadsReconcile: vi.fn(),
  afterTasks: [] as (() => Promise<void>)[],
}))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}))
vi.mock('@/lib/meta/lead-reconcile', () => ({ requestBackfill: h.requestBackfill, runLeadsReconcile: h.runLeadsReconcile }))

import { ForbiddenError } from '@/lib/auth/account'
import { POST } from './route'

const post = (origin = 'http://app.test') =>
  POST(new Request('http://app.test/api/meta/leads/backfill', { method: 'POST', headers: { host: 'app.test', origin } }))

beforeEach(() => {
  h.afterTasks.length = 0
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'admin' }))
  h.requestBackfill.mockReset().mockResolvedValue(2)
  h.runLeadsReconcile.mockReset().mockResolvedValue([])
})

describe('POST /api/meta/leads/backfill', () => {
  it('refuses cross-origin and non-admins', async () => {
    expect((await post('https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await post()).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('admin')
    expect(h.requestBackfill).not.toHaveBeenCalled()
  })

  it('flags the caller’s Pages and reads after responding', async () => {
    const res = await post()
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: true, pages: 2 })
    expect(h.requestBackfill).toHaveBeenCalledWith('acc-1')
    await h.afterTasks[0]()
    expect(h.runLeadsReconcile).toHaveBeenCalledWith({ accountId: 'acc-1', limit: 10 })
  })

  it('409s when no Page is picked', async () => {
    h.requestBackfill.mockResolvedValue(0)
    expect((await post()).status).toBe(409)
    expect(h.afterTasks).toHaveLength(0)
  })
})
