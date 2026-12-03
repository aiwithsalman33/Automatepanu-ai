import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  runInsightsSync: vi.fn(),
  afterTasks: [] as (() => Promise<void>)[],
}))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/meta/insights-sync', () => ({ runInsightsSync: h.runInsightsSync }))

import { GET } from './route'

const req = (secret?: string) =>
  new Request('http://app/api/meta/cron', { headers: secret ? { 'x-cron-secret': secret } : {} })

beforeEach(() => {
  h.afterTasks.length = 0
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret-123')
  h.runInsightsSync.mockResolvedValue([])
})

describe('GET /api/meta/cron', () => {
  it('503s when no secret is configured and 401s on a wrong one', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '')
    expect((await GET(req('x'))).status).toBe(503)
    vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret-123')
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('cron-secret-12X'))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('answers at once and syncs after the response, one tick at a time', async () => {
    const res = await GET(req('cron-secret-123'))
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: true })
    expect(h.runInsightsSync).not.toHaveBeenCalled()

    // A second tick while the first is still running is turned away.
    expect(await (await GET(req('cron-secret-123'))).json()).toMatchObject({ accepted: false })

    await h.afterTasks[0]()
    expect(h.runInsightsSync).toHaveBeenCalledWith({ limit: 2 })
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: true })
    await h.afterTasks.at(-1)!()
  })

  it('frees the lock even when the sync throws', async () => {
    h.runInsightsSync.mockRejectedValueOnce(new Error('db down'))
    await GET(req('cron-secret-123'))
    await h.afterTasks.at(-1)!()
    expect((await (await GET(req('cron-secret-123'))).json()).accepted).toBe(true)
    await h.afterTasks.at(-1)!()
  })
})
