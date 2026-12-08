import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), requireRole: vi.fn(), role: 'admin' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))

import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'
import { emptySchema } from '@/lib/forms/schema'
import { GET, POST } from './route'

let fake: FakeDb
const ADMIN = '44444444-4444-4444-8444-444444444444'

const form = (id: string, account: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: account,
  public_id: `pub${id.slice(0, 13).replace(/-/g, 'x')}`,
  title: 'Form',
  status: 'draft',
  version: 0,
  response_count: 0,
  last_response_at: null,
  created_by: ADMIN,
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
      form('11111111-1111-4111-8111-111111111111', 'A', { title: 'Contact us', created_at: '2026-12-02T10:00:00.000Z' }),
      form('22222222-2222-4222-8222-222222222222', 'A', { title: 'Event sign-up', status: 'published' }),
      form('33333333-3333-4333-8333-333333333333', 'A', { title: 'Old', deleted_at: '2026-12-03T10:00:00.000Z' }),
      form('55555555-5555-4555-8555-555555555555', 'B', { title: 'Other tenant' }),
    ],
    account_members: [{ account_id: 'A', user_id: ADMIN, full_name: 'Asha', account_role: 'admin' }],
  })
  const ctx = async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role })
  h.getCurrentAccount.mockImplementation(ctx)
  h.requireRole.mockImplementation(ctx)
})

const get = (qs = '') => GET(new Request(`http://app.test/api/forms?${qs}`))
const post = (body: unknown, origin = 'http://app.test') =>
  POST(
    new Request('http://app.test/api/forms', {
      method: 'POST',
      headers: { host: 'app.test', origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('GET /api/forms', () => {
  it('needs a signed-in member and a valid status', async () => {
    h.getCurrentAccount.mockRejectedValueOnce(new UnauthorizedError())
    expect((await get()).status).toBe(401)
    expect((await get('status=archived')).status).toBe(400)
  })

  it('lists the caller’s live forms, newest first, with who made them', async () => {
    const body = await (await get()).json()
    expect(body.forms.map((f: { title: string }) => f.title)).toEqual(['Contact us', 'Event sign-up'])
    expect(body.forms[0].created_by_name).toBe('Asha')
    expect(body).toMatchObject({ canEdit: true, canExport: true })
  })

  it('filters by status and search', async () => {
    expect((await (await get('status=published')).json()).forms.map((f: { title: string }) => f.title)).toEqual(['Event sign-up'])
    expect((await (await get('q=contact')).json()).forms.map((f: { title: string }) => f.title)).toEqual(['Contact us'])
  })

  it('tells agents and viewers what they may do', async () => {
    h.role = 'agent'
    expect(await (await get()).json()).toMatchObject({ canEdit: false, canExport: true })
    h.role = 'viewer'
    expect(await (await get()).json()).toMatchObject({ canEdit: false, canExport: false })
  })
})

describe('POST /api/forms', () => {
  it('refuses cross-origin requests and non-admins', async () => {
    expect((await post({ title: 'X' }, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await post({ title: 'X' })).status).toBe(403)
  })

  it('needs a title and a valid schema', async () => {
    expect((await post({ title: '   ' })).status).toBe(400)
    expect((await post({ title: 'X', schema: { sections: 'nope' } })).status).toBe(400)
  })

  it('creates a draft in the caller’s workspace with a random public id', async () => {
    const res = await post({ title: '  Spring   offer ', schema: emptySchema() })
    expect(res.status).toBe(201)
    const { id, public_id } = await res.json()
    expect(public_id).toMatch(/^[A-Za-z0-9_-]{16}$/)
    const row = fake.tables.forms.find((f) => f.id === id)
    expect(row).toMatchObject({ account_id: 'A', title: 'Spring offer', public_id })
  })
})
