import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  markAccountDue: vi.fn(),
  runInsightsSync: vi.fn(),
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
vi.mock('@/lib/meta/insights-sync', () => ({ markAccountDue: h.markAccountDue, runInsightsSync: h.runInsightsSync }))

import { ForbiddenError } from '@/lib/auth/account'
import { POST } from './route'

const post = (origin = 'http://app.test') =>
  new Request('http://app.test/api/meta/insights/sync', { method: 'POST', headers: { host: 'app.test', origin } })

beforeEach(() => {
  h.afterTasks.length = 0
  h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: `u-${Math.random()}`, role: 'admin' }))
  h.markAccountDue.mockResolvedValue(undefined)
  h.runInsightsSync.mockResolvedValue([])
})

describe('POST /api/meta/insights/sync', () => {
  it('refuses cross-origin and non-admins', async () => {
    expect((await POST(post('https://evil.test'))).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await POST(post())).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('admin')
    expect(h.markAccountDue).not.toHaveBeenCalled()
  })

  it('queues the caller’s own account and syncs it after responding', async () => {
    const res = await POST(post())
    expect(res.status).toBe(202)
    expect(h.markAccountDue).toHaveBeenCalledWith('acc-1')
    await h.afterTasks[0]()
    expect(h.runInsightsSync).toHaveBeenCalledWith({ accountId: 'acc-1', limit: 10 })
  })

  it('is rate limited per user', async () => {
    h.requireRole.mockImplementation(async () => ({ accountId: 'acc-1', userId: 'same-user', role: 'admin' }))
    const statuses = []
    for (let i = 0; i < 5; i++) statuses.push((await POST(post())).status)
    expect(statuses).toEqual([202, 202, 202, 202, 429])
  })
})
