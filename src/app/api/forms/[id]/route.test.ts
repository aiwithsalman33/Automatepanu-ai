import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), requireRole: vi.fn(), role: 'admin' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))

import { ForbiddenError } from '@/lib/auth/account'
import type { FormSchema } from '@/lib/forms/schema'
import { DELETE, GET, PATCH } from './route'
import { POST as PUBLISH } from './publish/route'
import { POST as STATUS } from './status/route'
import { POST as DUPLICATE } from './duplicate/route'

let fake: FakeDb
const F1 = '11111111-1111-4111-8111-111111111111'
const F2 = '22222222-2222-4222-8222-222222222222'
const FB = '33333333-3333-4333-8333-333333333333'
const AGENT = '44444444-4444-4444-8444-444444444444'
const VIEWER = '55555555-5555-4555-8555-555555555555'

const READY: FormSchema = {
  sections: [
    {
      id: 'sec1',
      title: '',
      fields: [
        { id: 'name1', type: 'short_text', label: 'Name', required: true, maps_to: 'name' },
        { id: 'phone1', type: 'phone', label: 'Phone', required: true, maps_to: 'phone' },
      ],
    },
  ],
}

const form = (id: string, account: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: account,
  public_id: `pub${id.slice(0, 13).replace(/-/g, 'x')}`,
  title: 'Contact us',
  description: null,
  status: 'draft',
  version: 0,
  schema: READY,
  published_schema: null,
  settings: {},
  theme: {},
  response_count: 0,
  last_response_at: null,
  created_by: AGENT,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  published_at: null,
  closed_at: null,
  deleted_at: null,
  ...extra,
})

beforeEach(() => {
  h.role = 'admin'
  fake = makeFakeDb({
    forms: [
      form(F1, 'A'),
      form(F2, 'A', { status: 'published', version: 2, published_schema: READY, response_count: 1 }),
      form(FB, 'B', { title: 'Other tenant' }),
    ],
    form_responses: [{ id: 'r1', account_id: 'A', form_id: F2 }],
    custom_fields: [{ id: 'cf1', account_id: 'A', field_name: 'Budget' }],
    tags: [{ id: 't1', account_id: 'A', name: 'hot', color: null }],
    account_members: [
      { account_id: 'A', user_id: AGENT, full_name: 'Asha', account_role: 'agent' },
      { account_id: 'A', user_id: VIEWER, full_name: 'Vik', account_role: 'viewer' },
    ],
  })
  const ctx = async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role })
  h.getCurrentAccount.mockImplementation(ctx)
  h.requireRole.mockImplementation(ctx)
})

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const req = (method: string, body?: unknown, origin = 'http://app.test') =>
  new Request('http://app.test/api/forms/x', {
    method,
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const row = (id: string) => fake.tables.forms.find((f) => f.id === id)!

describe('GET /api/forms/:id', () => {
  it('returns the form with the builder’s pickers', async () => {
    const body = await (await GET(req('GET'), ctx(F1))).json()
    expect(body.form).toMatchObject({ id: F1, title: 'Contact us', has_unpublished_changes: true })
    expect(body.customFields).toEqual([{ id: 'cf1', name: 'Budget' }])
    expect(body.tags).toHaveLength(1)
    expect(body.members).toEqual([{ userId: AGENT, name: 'Asha', role: 'agent' }])
  })

  it('hides other workspaces’ forms and bad ids', async () => {
    expect((await GET(req('GET'), ctx(FB))).status).toBe(404)
    expect((await GET(req('GET'), ctx('nope'))).status).toBe(404)
  })
})

describe('PATCH /api/forms/:id (autosave)', () => {
  it('saves the draft without touching what’s live', async () => {
    const res = await PATCH(req('PATCH', { title: 'Renamed', settings: { create_lead: false } }), ctx(F2))
    expect(res.status).toBe(200)
    expect(row(F2)).toMatchObject({ title: 'Renamed', status: 'published', version: 2 })
    expect((row(F2).settings as { create_lead: boolean }).create_lead).toBe(false)
  })

  it('refuses bad input, non-admins, cross-origin and other tenants', async () => {
    expect((await PATCH(req('PATCH', { title: '' }), ctx(F1))).status).toBe(400)
    expect((await PATCH(req('PATCH', { schema: { sections: [{ id: 'x' }] } }), ctx(F1))).status).toBe(400)
    expect((await PATCH(req('PATCH', { title: 'X' }, 'https://evil.test'), ctx(F1))).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await PATCH(req('PATCH', { title: 'X' }), ctx(F1))).status).toBe(403)
    expect((await PATCH(req('PATCH', { title: 'X' }), ctx(FB))).status).toBe(404)
    expect(row(FB).title).toBe('Other tenant')
  })
})

describe('DELETE /api/forms/:id', () => {
  it('removes a form nobody answered', async () => {
    expect(await (await DELETE(req('DELETE'), ctx(F1))).json()).toEqual({ deleted: 'hard' })
    expect(fake.tables.forms.find((f) => f.id === F1)).toBeUndefined()
  })

  it('keeps a form with responses, closed and hidden', async () => {
    expect(await (await DELETE(req('DELETE'), ctx(F2))).json()).toEqual({ deleted: 'soft' })
    expect(row(F2)).toMatchObject({ status: 'closed' })
    expect(row(F2).deleted_at).toBeTruthy()
    expect((await GET(req('GET'), ctx(F2))).status).toBe(404)
  })

  it('soft-deletes when a response lands between the count and the delete', async () => {
    row(F1).response_count = 1 // bumped by a concurrent insert's trigger
    expect(await (await DELETE(req('DELETE'), ctx(F1))).json()).toEqual({ deleted: 'soft' })
    expect(row(F1).deleted_at).toBeTruthy()
  })

  it('can’t delete another workspace’s form', async () => {
    expect((await DELETE(req('DELETE'), ctx(FB))).status).toBe(404)
    expect(row(FB)).toBeTruthy()
  })
})

describe('POST /api/forms/:id/publish', () => {
  it('copies the draft live and bumps the version', async () => {
    const body = await (await PUBLISH(req('POST'), ctx(F1))).json()
    expect(body.form).toMatchObject({ status: 'published', version: 1, has_unpublished_changes: false })
    expect(row(F1).published_schema).toEqual(READY)
    expect(row(F1).published_at).toBeTruthy()
  })

  it('keeps a closed form closed', async () => {
    row(F2).status = 'closed'
    await PUBLISH(req('POST'), ctx(F2))
    expect(row(F2)).toMatchObject({ status: 'closed', version: 3 })
  })

  it('lists what to fix instead of publishing a broken form', async () => {
    row(F1).schema = { sections: [{ id: 's', title: '', fields: [] }] }
    const res = await PUBLISH(req('POST'), ctx(F1))
    expect(res.status).toBe(422)
    expect((await res.json()).issues.map((i: { code: string }) => i.code)).toContain('no_fields')
    expect(row(F1)).toMatchObject({ status: 'draft', version: 0 })
  })
})

describe('POST /api/forms/:id/status', () => {
  it('closes a published form and reopens it', async () => {
    expect((await STATUS(req('POST', { action: 'close' }), ctx(F2))).status).toBe(200)
    expect(row(F2).status).toBe('closed')
    expect((await STATUS(req('POST', { action: 'reopen' }), ctx(F2))).status).toBe(200)
    expect(row(F2)).toMatchObject({ status: 'published', closed_at: null })
  })

  it('refuses impossible moves and unknown actions', async () => {
    expect((await STATUS(req('POST', { action: 'close' }), ctx(F1))).status).toBe(409)
    expect((await STATUS(req('POST', { action: 'reopen' }), ctx(F1))).status).toBe(409)
    expect((await STATUS(req('POST', { action: 'archive' }), ctx(F1))).status).toBe(400)
  })
})

describe('POST /api/forms/:id/duplicate', () => {
  it('makes a new draft copy with a fresh public id', async () => {
    const res = await DUPLICATE(req('POST'), ctx(F2))
    expect(res.status).toBe(201)
    const { id, public_id } = await res.json()
    expect(public_id).not.toBe(row(F2).public_id)
    expect(row(id)).toMatchObject({ account_id: 'A', title: 'Contact us (copy)', schema: READY })
    expect(row(id).published_schema).toBeUndefined()
  })
})
