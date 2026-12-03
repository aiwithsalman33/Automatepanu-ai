import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ process: vi.fn(), afterTasks: [] as (() => Promise<void>)[] }))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/meta/lead-webhook', () => ({ processLeadgenChanges: h.process }))

import { GET, POST } from './route'

const SECRET = 'app-secret-xyz'
const sign = (body: string, secret = SECRET) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`
const post = (body: string, signature?: string, headers: Record<string, string> = {}) =>
  new Request('http://app.test/api/meta/leads/webhook', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...(signature ? { 'x-hub-signature-256': signature } : {}), ...headers },
  })
const payload = JSON.stringify({
  object: 'page',
  entry: [{ id: '111', changes: [{ field: 'leadgen', value: { leadgen_id: '9001', page_id: '111', form_id: '700' } }] }],
})

beforeEach(() => {
  h.afterTasks.length = 0
  h.process.mockReset().mockResolvedValue(undefined)
  vi.stubEnv('META_APP_SECRET', SECRET)
  vi.stubEnv('META_LEADS_VERIFY_TOKEN', 'verify-me')
})

describe('GET /api/meta/leads/webhook', () => {
  const get = (qs: string) => GET(new Request(`http://app.test/api/meta/leads/webhook?${qs}`))

  it('answers the challenge only for the right verify token', async () => {
    const ok = await get('hub.mode=subscribe&hub.challenge=12345&hub.verify_token=verify-me')
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('12345')
    expect((await get('hub.mode=subscribe&hub.challenge=1&hub.verify_token=nope')).status).toBe(403)
    expect((await get('hub.mode=unsubscribe&hub.challenge=1&hub.verify_token=verify-me')).status).toBe(403)
  })

  it('refuses when no verify token is configured', async () => {
    vi.stubEnv('META_LEADS_VERIFY_TOKEN', '')
    expect((await get('hub.mode=subscribe&hub.challenge=1&hub.verify_token=')).status).toBe(503)
  })
})

describe('POST /api/meta/leads/webhook', () => {
  it('rejects a missing or wrong signature', async () => {
    expect((await POST(post(payload))).status).toBe(401)
    expect((await POST(post(payload, sign(payload, 'other-secret')))).status).toBe(401)
    expect((await POST(post(payload, sign(`${payload} `)))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('rejects an oversized body before checking anything else', async () => {
    const big = 'x'.repeat(300 * 1024)
    expect((await POST(post(big, sign(big)))).status).toBe(413)
    expect((await POST(post('{}', sign('{}'), { 'content-length': String(10 * 1024 * 1024) }))).status).toBe(413)
  })

  it('acks at once and processes the leads after the response', async () => {
    const res = await POST(post(payload, sign(payload)))
    expect(res.status).toBe(200)
    expect(h.process).not.toHaveBeenCalled()
    await h.afterTasks[0]()
    expect(h.process).toHaveBeenCalledWith([
      { pageId: '111', formId: '700', leadgenId: '9001', adId: null, adgroupId: null, createdTime: null },
    ])
  })

  it('acks non-lead events without scheduling work, and 400s on bad JSON', async () => {
    const other = JSON.stringify({ object: 'page', entry: [{ id: '1', changes: [{ field: 'feed', value: {} }] }] })
    expect((await POST(post(other, sign(other)))).status).toBe(200)
    expect(h.afterTasks).toHaveLength(0)
    expect((await POST(post('{nope', sign('{nope')))).status).toBe(400)
  })
})
