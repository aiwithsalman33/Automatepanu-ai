import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encrypt } from '@/lib/whatsapp/encryption'
import { makeFakeDb } from '@/lib/meta/testing/fake-db'
import type { DbClient } from '@/lib/db/server'

const h = vi.hoisted(() => ({ process: vi.fn(), afterTasks: [] as (() => Promise<void>)[], db: null as unknown }))
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => {
    h.afterTasks.push(fn)
  },
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => h.db as DbClient }))
vi.mock('@/lib/meta/lead-webhook', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/meta/lead-webhook')>()),
  processLeadgenChanges: h.process,
}))

import { GET, POST } from './route'

// Each workspace's leadgen webhooks are signed with ITS OWN app secret.
const SECRET_A = 'a'.repeat(32)
const SECRET_B = 'b'.repeat(32)
const VERIFY_A = '1'.repeat(48)
const sign = (body: string, secret = SECRET_A) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`
const post = (body: string, signature?: string, headers: Record<string, string> = {}) =>
  new Request('http://app.test/api/meta/leads/webhook', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...(signature ? { 'x-hub-signature-256': signature } : {}), ...headers },
  })
const change = (pageId: string, leadgenId: string) => ({
  field: 'leadgen',
  value: { leadgen_id: leadgenId, page_id: pageId, form_id: '700' },
})
const payload = (...changes: ReturnType<typeof change>[]) =>
  JSON.stringify({ object: 'page', entry: [{ id: changes[0].value.page_id, changes }] })

beforeEach(() => {
  h.afterTasks.length = 0
  h.process.mockReset().mockResolvedValue(undefined)
  h.db = makeFakeDb({
    meta_connections: [
      { id: 'c-a', account_id: 'A', status: 'connected', app_secret: encrypt(SECRET_A), webhook_verify_token: VERIFY_A },
      { id: 'c-b', account_id: 'B', status: 'connected', app_secret: encrypt(SECRET_B), webhook_verify_token: '2'.repeat(48) },
      { id: 'c-c', account_id: 'C', status: 'connected', app_secret: null, webhook_verify_token: '3'.repeat(48) },
      { id: 'c-old', account_id: 'D', status: 'disconnected', app_secret: null, webhook_verify_token: '4'.repeat(48) },
    ],
    meta_pages: [
      { account_id: 'A', page_id: '111', is_selected: true },
      { account_id: 'B', page_id: '222', is_selected: true },
      { account_id: 'C', page_id: '333', is_selected: true },
    ],
  }).db
})

describe('GET /api/meta/leads/webhook', () => {
  const get = (qs: string) => GET(new Request(`http://app.test/api/meta/leads/webhook?${qs}`))

  it('answers the challenge for a workspace’s verify token', async () => {
    const ok = await get(`hub.mode=subscribe&hub.challenge=12345&hub.verify_token=${VERIFY_A}`)
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('12345')
  })

  it('refuses unknown, disconnected or malformed tokens and other modes', async () => {
    expect((await get(`hub.mode=subscribe&hub.challenge=1&hub.verify_token=${'9'.repeat(48)}`)).status).toBe(403)
    expect((await get(`hub.mode=subscribe&hub.challenge=1&hub.verify_token=${'4'.repeat(48)}`)).status).toBe(403)
    expect((await get('hub.mode=subscribe&hub.challenge=1&hub.verify_token=nope')).status).toBe(403)
    expect((await get(`hub.mode=unsubscribe&hub.challenge=1&hub.verify_token=${VERIFY_A}`)).status).toBe(403)
  })
})

describe('POST /api/meta/leads/webhook', () => {
  it('rejects a missing or wrong signature', async () => {
    const body = payload(change('111', '9001'))
    expect((await POST(post(body))).status).toBe(401)
    expect((await POST(post(body, sign(body, 'other-secret')))).status).toBe(401)
    expect((await POST(post(body, sign(`${body} `)))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('rejects a lead signed with another workspace’s secret', async () => {
    const body = payload(change('111', '9001'))
    expect((await POST(post(body, sign(body, SECRET_B)))).status).toBe(401)
    expect(h.afterTasks).toHaveLength(0)
  })

  it('rejects leads for a workspace without an app secret', async () => {
    const body = payload(change('333', '9003'))
    expect((await POST(post(body, sign(body, '')))).status).toBe(401)
  })

  it('rejects an oversized body before checking anything else', async () => {
    const big = 'x'.repeat(300 * 1024)
    expect((await POST(post(big, sign(big)))).status).toBe(413)
    expect((await POST(post('{}', sign('{}'), { 'content-length': String(10 * 1024 * 1024) }))).status).toBe(413)
  })

  it('acks at once and processes only the changes its workspace signed', async () => {
    const body = payload(change('111', '9001'), change('222', '9002'))
    const res = await POST(post(body, sign(body, SECRET_A)))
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
