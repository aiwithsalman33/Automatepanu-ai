import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ retry: vi.fn(), afterTasks: [] as (() => Promise<void>)[] }))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => ({}) }))
vi.mock('@/lib/forms/forms-cron', () => ({ retryPendingResponses: h.retry }))

import { GET } from './route'

const req = (secret?: string) => new Request('http://app/api/forms/cron', { headers: secret ? { 'x-cron-secret': secret } : {} })

async function drain() {
  while (h.afterTasks.length) await h.afterTasks.shift()!()
}

beforeEach(async () => {
  await drain()
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret-123')
  h.retry.mockReset().mockResolvedValue({ checked: 0, done: 0, failed: 0 })
})

describe('GET /api/forms/cron', () => {
  it('needs the cron secret', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('wrong-secret-12'))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('answers at once and retries pending responses after, one run at a time', async () => {
    const first = await GET(req('cron-secret-123'))
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ accepted: true })
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: false, reason: 'busy' })
    await drain()
    expect(h.retry).toHaveBeenCalledWith({}, { limit: 25 })
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: true })
  })
})
