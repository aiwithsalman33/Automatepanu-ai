import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  retry: vi.fn(),
  retention: vi.fn(),
  purge: vi.fn(),
  store: { put: vi.fn(), get: vi.fn(), delete: vi.fn() },
  afterTasks: [] as (() => Promise<void>)[],
}))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => ({}) }))
vi.mock('@/lib/storage/s3', () => ({ objectStore: () => h.store }))
vi.mock('@/lib/forms/forms-cron', () => ({
  retryPendingResponses: h.retry,
  applyRetention: h.retention,
  purgeDeletedFiles: h.purge,
}))

import { GET } from './route'

const req = (secret?: string) => new Request('http://app/api/forms/cron', { headers: secret ? { 'x-cron-secret': secret } : {} })

async function drain() {
  while (h.afterTasks.length) await h.afterTasks.shift()!()
}

beforeEach(async () => {
  await drain()
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret-123')
  h.retry.mockReset().mockResolvedValue({ checked: 0, done: 0, failed: 0 })
  h.retention.mockReset().mockResolvedValue({ forms: 0, deleted: 0 })
  h.purge.mockReset().mockResolvedValue({ purged: 0, failed: 0, gaveUp: 0 })
})

describe('GET /api/forms/cron', () => {
  it('needs the cron secret', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('wrong-secret-12'))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('answers at once, then retries, applies retention and purges files, one run at a time', async () => {
    const first = await GET(req('cron-secret-123'))
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ accepted: true })
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: false, reason: 'busy' })
    await drain()
    expect(h.retry).toHaveBeenCalledWith({}, { limit: 25 })
    expect(h.retention).toHaveBeenCalledWith({})
    expect(h.purge).toHaveBeenCalledWith({}, h.store)
    expect(await (await GET(req('cron-secret-123'))).json()).toEqual({ accepted: true })
  })

  it('keeps going when one job fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.retry.mockRejectedValue(new Error('db down'))
    await GET(req('cron-secret-123'))
    await drain()
    expect(h.retention).toHaveBeenCalled()
    expect(h.purge).toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith('[forms] cron retry failed:', 'db down')
    error.mockRestore()
  })
})
