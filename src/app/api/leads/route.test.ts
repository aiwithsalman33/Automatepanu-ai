import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), requireRole: vi.fn(), role: 'agent' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))

import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'
import { GET, PATCH } from './route'

let fake: FakeDb
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const LB = '33333333-3333-4333-8333-333333333333'
const AGENT = '44444444-4444-4444-8444-444444444444'
const VIEWER = '55555555-5555-4555-8555-555555555555'

const lead = (id: string, account: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: account,
  leadgen_id: id.slice(0, 4).replace(/\D/g, '9') || '9',
  status: 'new',
  created_time: '2026-12-01T10:00:00.000Z',
  full_name: 'Lead',
  form_id: '700',
  campaign_id: '2385001',
  campaign_name: 'Kitchen',
  ...extra,
})

beforeEach(() => {
  fake = makeFakeDb({
    meta_leads: [
      lead(L1, 'A', { full_name: 'Priya', created_time: '2026-12-02T10:00:00.000Z' }),
      lead(L2, 'A', { full_name: 'Ravi', status: 'contacted' }),
      lead(LB, 'B', { full_name: 'Other tenant' }),
    ],
    meta_lead_forms: [{ account_id: 'A', form_id: '700', name: 'Kitchen enquiry', page_id: '111' }],
    account_members: [
      { account_id: 'A', user_id: AGENT, full_name: 'Asha', account_role: 'agent' },
      { account_id: 'A', user_id: VIEWER, full_name: 'Vik', account_role: 'viewer' },
    ],
    meta_connections: [{ account_id: 'A', status: 'connected' }],
    meta_pages: [{ account_id: 'A', page_id: '111', name: 'Page', is_selected: true }],
  })
  h.getCurrentAccount.mockImplementation(async () => ({ supabase: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role }))
  h.requireRole.mockImplementation(async () => ({ supabase: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role }))
})

const get = (qs = '') => GET(new Request(`http://app.test/api/leads?${qs}`))
const patch = (body: unknown, origin = 'http://app.test') =>
  PATCH(
    new Request('http://app.test/api/leads', {
      method: 'PATCH',
      headers: { host: 'app.test', origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('GET /api/leads', () => {
  it('needs a signed-in member and a valid query', async () => {
    h.getCurrentAccount.mockRejectedValueOnce(new UnauthorizedError())
    expect((await get()).status).toBe(401)
    expect((await get('status=hot')).status).toBe(400)
  })

  it('lists only the caller’s leads, newest first, with form names and filter options', async () => {
    const body = await (await get()).json()
    expect(body.leads.map((l: { full_name: string }) => l.full_name)).toEqual(['Priya', 'Ravi'])
    expect(body.leads[0].form_name).toBe('Kitchen enquiry')
    expect(body.campaigns).toEqual([{ campaignId: '2385001', name: 'Kitchen' }])
    expect(body.members).toEqual([{ userId: AGENT, name: 'Asha' }]) // viewers can't be assigned
    expect(body).toMatchObject({ connection: 'connected', canEdit: true, canManage: false, nextCursor: null })
  })

  it('filters by status and pages with a cursor', async () => {
    expect((await (await get('status=contacted')).json()).leads.map((l: { id: string }) => l.id)).toEqual([L2])
    const first = await (await get('limit=1')).json()
    expect(first.leads).toHaveLength(1)
    expect(first.nextCursor).toBeTruthy()
    const second = await (await get(`limit=1&cursor=${first.nextCursor}`)).json()
    expect(second.leads.map((l: { id: string }) => l.id)).toEqual([L2])
  })

  it('tells viewers they cannot edit', async () => {
    h.role = 'viewer'
    expect((await (await get()).json()).canEdit).toBe(false)
    h.role = 'agent'
  })
})

describe('PATCH /api/leads', () => {
  it('refuses cross-origin requests and viewers', async () => {
    expect((await patch({ ids: [L1], status: 'qualified' }, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await patch({ ids: [L1], status: 'qualified' })).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('agent')
  })

  it('validates the body', async () => {
    for (const body of [{}, { ids: [] }, { ids: ['nope'], status: 'new' }, { ids: [L1], status: 'hot' }, { ids: [L1] }, { ids: [L1], assignedTo: 'x' }]) {
      expect((await patch(body)).status).toBe(400)
    }
  })

  it('updates only the caller’s leads', async () => {
    const res = await patch({ ids: [L1, LB], status: 'qualified' })
    expect(await res.json()).toEqual({ updated: 1 })
    expect(fake.tables.meta_leads.find((l) => l.id === L1)).toMatchObject({ status: 'qualified' })
    expect(fake.tables.meta_leads.find((l) => l.id === L1)?.status_changed_at).toBeTruthy()
    expect(fake.tables.meta_leads.find((l) => l.id === LB)).toMatchObject({ status: 'new' })
  })

  it('assigns only to non-viewer members of the workspace', async () => {
    expect((await patch({ ids: [L1], assignedTo: VIEWER })).status).toBe(400)
    expect((await patch({ ids: [L1], assignedTo: AGENT })).status).toBe(200)
    expect(fake.tables.meta_leads.find((l) => l.id === L1)?.assigned_to).toBe(AGENT)
    expect((await patch({ ids: [L1], assignedTo: null })).status).toBe(200)
    expect(fake.tables.meta_leads.find((l) => l.id === L1)?.assigned_to).toBeNull()
  })
})
