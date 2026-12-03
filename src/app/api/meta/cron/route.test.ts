import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  runInsightsSync: vi.fn(),
  runLeadsReconcile: vi.fn(),
  afterTasks: [] as (() => Promise<void>)[],
}))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/meta/insights-sync', () => ({ runInsightsSync: h.runInsightsSync }))
vi.mock('@/lib/meta/lead-reconcile', () => ({ runLeadsReconcile: h.runLeadsReconcile }))

import { GET } from './route'

const req = (secret?: string) =>
  new Request('http://app/api/meta/cron', { headers: secret ? { 'x-cron-secret': secret } : {} })

async function drain() {
  while (h.afterTasks.length) await h.afterTasks.shift()!()
}

beforeEach(async () => {
  await drain()
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret-123')
  h.runInsightsSync.mockReset().mockResolvedValue([])
  h.runLeadsReconcile.mockReset().mockResolvedValue([])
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

  it('answers at once and runs both jobs after the response, one tick of each at a time', async () => {
    const res = await GET(req('cron-secret-123'))
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: true, jobs: ['insights', 'leads'] })
    expect(h.runInsightsSync).not.toHaveBeenCalled()

    // Both still running → turned away.
    expect(await (await GET(req('cron-secret-123'))).json()).toMatchObject({ accepted: false })

    // Leads finishes first; the next tick starts only the leads job.
    await h.afterTasks[1]()
    expect(h.runLeadsReconcile).toHaveBeenCalledWith({ limit: 5 })
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: true, jobs: ['leads'] })

    await drain()
    expect(h.runInsightsSync).toHaveBeenCalledWith({ limit: 2 })
  })

  it('frees the lock even when a job throws', async () => {
    h.runInsightsSync.mockRejectedValueOnce(new Error('db down'))
    h.runLeadsReconcile.mockRejectedValueOnce(new Error('meta down'))
    await GET(req('cron-secret-123'))
    await drain()
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: true, jobs: ['insights', 'leads'] })
  })
})
