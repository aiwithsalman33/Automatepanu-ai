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
import { DELETE, GET, PATCH, POST } from './route'

let fake: FakeDb
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const LB = '33333333-3333-4333-8333-333333333333'
const AGENT = '44444444-4444-4444-8444-444444444444'
const VIEWER = '55555555-5555-4555-8555-555555555555'
const TAG_A = '66666666-6666-4666-8666-666666666666'
const TAG_B = '77777777-7777-4777-8777-777777777777'
const C1 = '88888888-8888-4888-8888-888888888888'
const CB = '99999999-9999-4999-8999-999999999999'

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
  source: 'webhook',
  ...extra,
})

beforeEach(() => {
  fake = makeFakeDb({
    meta_leads: [
      lead(L1, 'A', { full_name: 'Priya', created_time: '2026-12-02T10:00:00.000Z', contact_id: C1 }),
      lead(L2, 'A', { full_name: 'Ravi', status: 'contacted' }),
      lead(LB, 'B', { full_name: 'Other tenant', contact_id: CB }),
    ],
    contacts: [
      { id: C1, account_id: 'A' },
      { id: CB, account_id: 'B' },
    ],
    tags: [
      { id: TAG_A, account_id: 'A', name: 'hot', color: '#f00' },
      { id: TAG_B, account_id: 'B', name: 'theirs', color: null },
    ],
    contact_tags: [],
    meta_lead_forms: [{ account_id: 'A', form_id: '700', name: 'Kitchen enquiry', page_id: '111' }],
    account_members: [
      { account_id: 'A', user_id: AGENT, full_name: 'Asha', account_role: 'agent' },
      { account_id: 'A', user_id: VIEWER, full_name: 'Vik', account_role: 'viewer' },
    ],
    meta_connections: [{ account_id: 'A', status: 'connected' }],
    meta_pages: [{ account_id: 'A', page_id: '111', name: 'Page', is_selected: true }],
  })
  h.getCurrentAccount.mockImplementation(async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role }))
  h.requireRole.mockImplementation(async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role }))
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

describe('PATCH /api/leads with addTagId', () => {
  it("tags the selected leads' contacts with one of the workspace's tags", async () => {
    const res = await patch({ ids: [L1, L2, LB], addTagId: TAG_A })
    expect(await res.json()).toEqual({ updated: 0, tagged: 1, tagId: TAG_A })
    expect(fake.tables.contact_tags).toEqual([expect.objectContaining({ contact_id: C1, tag_id: TAG_A })])
  })

  it("refuses another workspace's tag or a malformed id", async () => {
    expect((await patch({ ids: [L1], addTagId: TAG_B })).status).toBe(400)
    expect((await patch({ ids: [L1], addTagId: 'hot' })).status).toBe(400)
    expect(fake.tables.contact_tags).toEqual([])
  })

  it('can change status and tag in one call', async () => {
    const res = await patch({ ids: [L1], status: 'qualified', addTagId: TAG_A })
    expect(await res.json()).toEqual({ updated: 1, tagged: 1, tagId: TAG_A })
  })
})

describe('GET /api/leads tags', () => {
  it("offers only the workspace's tags for bulk tagging", async () => {
    const body = await (await get()).json()
    expect(body.tags).toEqual([expect.objectContaining({ id: TAG_A, name: 'hot', color: '#f00' })])
  })
})

const send = (method: 'POST' | 'DELETE', body: unknown, origin = 'http://app.test') => {
  const req = new Request('http://app.test/api/leads', {
    method,
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return method === 'POST' ? POST(req) : DELETE(req)
}

describe('POST /api/leads (add a lead by hand)', () => {
  it('refuses cross-origin requests and viewers', async () => {
    expect((await send('POST', { fullName: 'Meena' }, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await send('POST', { fullName: 'Meena' })).status).toBe(403)
    expect(h.requireRole).toHaveBeenLastCalledWith('agent')
  })

  it('needs a name, phone or email, and valid values', async () => {
    expect((await send('POST', { city: 'Pune' })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', email: 'not-an-email' })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', phone: '12' })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', status: 'bogus' })).status).toBe(400)
    expect((await send('POST', { fullName: 'x'.repeat(121) })).status).toBe(400)
    expect(fake.tables.meta_leads).toHaveLength(3)
  })

  it('stores a manual lead in the caller’s workspace and links a contact by phone', async () => {
    const res = await send('POST', {
      fullName: 'Meena',
      phone: '98765 43210',
      email: 'meena@example.com',
      notes: 'Called about a kitchen',
      status: 'contacted',
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    const row = fake.tables.meta_leads.find((l) => l.id === body.leadId)!
    expect(row).toMatchObject({
      account_id: 'A',
      source: 'manual',
      leadgen_id: null,
      full_name: 'Meena',
      phone: '+919876543210',
      status: 'contacted',
      answers: [{ key: 'notes', label: 'Notes', value: 'Called about a kitchen' }],
    })
    expect(row.contact_id).toBeTruthy()
    const contact = fake.tables.contacts.find((c) => c.id === row.contact_id)!
    expect(contact).toMatchObject({ account_id: 'A', phone: '+919876543210', name: 'Meena' })
    expect(body).toMatchObject({ contactCreated: true })
  })

  it('assigns only to non-viewer members of the workspace', async () => {
    expect((await send('POST', { fullName: 'Meena', assignedTo: VIEWER })).status).toBe(400)
    const ok = await send('POST', { fullName: 'Meena', assignedTo: AGENT })
    expect(ok.status).toBe(201)
    const { leadId } = await ok.json()
    expect(fake.tables.meta_leads.find((l) => l.id === leadId)?.assigned_to).toBe(AGENT)
  })

  const tagNamesOf = (contactId: string) =>
    fake.tables.contact_tags
      .filter((ct) => ct.contact_id === contactId)
      .map((ct) => fake.tables.tags.find((t) => t.id === ct.tag_id)?.name)
      .sort()

  it('adds existing tags to the lead’s contact', async () => {
    const res = await send('POST', { fullName: 'Meena', phone: '98765 43210', tagIds: [TAG_A] })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.tagsSkipped).toBe(false)
    expect(tagNamesOf(body.contactId)).toEqual(['hot', 'manual-lead'])
  })

  it('refuses tags from another workspace or unknown tags', async () => {
    expect((await send('POST', { fullName: 'Meena', phone: '98765 43210', tagIds: [TAG_B] })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', tagIds: ['nope'] })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', newTags: ['x'.repeat(51)] })).status).toBe(400)
    expect((await send('POST', { fullName: 'Meena', newTags: 'vip' })).status).toBe(400)
    expect(fake.tables.meta_leads).toHaveLength(3)
  })

  it('lets only admins and owners create new tags', async () => {
    const res = await send('POST', { fullName: 'Meena', phone: '98765 43210', newTags: ['VIP'] })
    expect(res.status).toBe(403)
    expect(fake.tables.tags.map((t) => t.name)).not.toContain('VIP')
    expect(fake.tables.meta_leads).toHaveLength(3)
  })

  it('creates new tags for an admin, reusing one that exists with the same name', async () => {
    h.role = 'admin'
    try {
      const res = await send('POST', { fullName: 'Meena', phone: '98765 43210', newTags: ['VIP', '  Hot ', 'vip'] })
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(tagNamesOf(body.contactId)).toEqual(['VIP', 'hot', 'manual-lead'])
      const vip = fake.tables.tags.filter((t) => t.name === 'VIP')
      expect(vip).toHaveLength(1)
      expect(vip[0]).toMatchObject({ account_id: 'A' })
      expect(fake.tables.tags.filter((t) => String(t.name).toLowerCase() === 'hot')).toHaveLength(1)
    } finally {
      h.role = 'agent'
    }
  })

  it('says when tags could not be kept because there is no contact', async () => {
    const res = await send('POST', { fullName: 'Meena', tagIds: [TAG_A] })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ contactId: null, tagsSkipped: true })
  })
})

describe('DELETE /api/leads', () => {
  it('is for owners and admins only, same origin', async () => {
    expect((await send('DELETE', { ids: [L1] }, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await send('DELETE', { ids: [L1] })).status).toBe(403)
    expect(h.requireRole).toHaveBeenLastCalledWith('admin')
    expect(fake.tables.meta_leads).toHaveLength(3)
  })

  it('validates the ids', async () => {
    expect((await send('DELETE', { ids: [] })).status).toBe(400)
    expect((await send('DELETE', { ids: ['nope'] })).status).toBe(400)
  })

  it('deletes only the caller’s leads and keeps their contacts', async () => {
    const res = await send('DELETE', { ids: [L1, LB] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ deleted: 1 })
    expect(fake.tables.meta_leads.map((l) => l.id).sort()).toEqual([L2, LB].sort())
    expect(fake.tables.contacts.map((c) => c.id)).toContain(C1)
  })
})

describe('GET /api/leads sources', () => {
  it('filters by source and counts each tab for the caller’s workspace', async () => {
    fake.tables.meta_leads.push(lead('44444444-aaaa-4444-8444-444444444444', 'A', { source: 'manual', leadgen_id: null, full_name: 'Walk-in' }))
    fake.tables.meta_leads.push(lead('55555555-aaaa-4555-8555-555555555555', 'B', { source: 'manual', leadgen_id: null }))
    const all = await (await get()).json()
    expect(all.counts).toEqual({ all: 3, meta: 2, manual: 1, form: 0 })
    expect(all.canCreateTags).toBe(false)
    const manual = await (await get('source=manual')).json()
    expect(manual.leads.map((l: { full_name: string }) => l.full_name)).toEqual(['Walk-in'])
    const meta = await (await get('source=meta')).json()
    expect(meta.leads.map((l: { full_name: string }) => l.full_name)).toEqual(['Priya', 'Ravi'])
    fake.tables.meta_leads.push(lead('66666666-aaaa-4666-8666-666666666666', 'A', { source: 'website_form', leadgen_id: null, full_name: 'From site' }))
    const withForm = await (await get()).json()
    expect(withForm.counts).toEqual({ all: 4, meta: 2, manual: 1, form: 1 })
    const form = await (await get('source=form')).json()
    expect(form.leads.map((l: { full_name: string }) => l.full_name)).toEqual(['From site'])
    // A website-form lead is not a Meta lead.
    expect((await (await get('source=meta')).json()).leads).toHaveLength(2)
    expect((await get('source=webhook')).status).toBe(400)
  })
})

describe('GET /api/leads campaigns', () => {
  it('offers every campaign of the workspace, not only those with leads', async () => {
    fake.tables.meta_campaigns = [
      { account_id: 'A', campaign_id: '2385009', name: 'Paused offer' },
      { account_id: 'B', campaign_id: '2385777', name: 'Their campaign' },
    ]
    const body = await (await get()).json()
    expect(body.campaigns).toEqual([
      { campaignId: '2385001', name: 'Kitchen' },
      { campaignId: '2385009', name: 'Paused offer' },
    ])
  })
})

describe('PATCH /api/leads with newTag', () => {
  it('lets only admins and owners create a tag from the bulk bar', async () => {
    expect((await patch({ ids: [L1], newTag: 'VIP' })).status).toBe(403)
    expect(fake.tables.tags.map((t) => t.name)).not.toContain('VIP')
    expect(fake.tables.contact_tags).toEqual([])
  })

  it('creates the tag for an admin, or reuses one with the same name, and tags the contacts', async () => {
    h.role = 'admin'
    try {
      const res = await patch({ ids: [L1, LB], newTag: '  VIP ' })
      expect(res.status).toBe(200)
      const vip = fake.tables.tags.filter((t) => t.name === 'VIP')
      expect(vip).toEqual([expect.objectContaining({ account_id: 'A' })])
      expect(await res.json()).toEqual({ updated: 0, tagged: 1, tagId: vip[0].id })
      expect(fake.tables.contact_tags).toEqual([expect.objectContaining({ contact_id: C1, tag_id: vip[0].id })])

      const again = await (await patch({ ids: [L1], newTag: 'HOT' })).json()
      expect(again.tagId).toBe(TAG_A)
      expect(fake.tables.tags).toHaveLength(3)
    } finally {
      h.role = 'agent'
    }
  })

  it('validates the new tag name', async () => {
    h.role = 'admin'
    try {
      for (const newTag of ['', '   ', 'x'.repeat(51), 42]) {
        expect((await patch({ ids: [L1], newTag })).status).toBe(400)
      }
      expect((await patch({ ids: [L1], newTag: 'VIP', addTagId: TAG_A })).status).toBe(400)
      expect(fake.tables.tags).toHaveLength(2)
    } finally {
      h.role = 'agent'
    }
  })
})

describe('PATCH /api/leads assignment notifications', () => {
  const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const as = (userId: string) =>
    h.requireRole.mockImplementationOnce(async () => ({ db: fake.db, accountId: 'A', userId, role: 'agent' }))
  const notes = () => fake.tables.notifications ?? []
  const leadRow = (id: string) => fake.tables.meta_leads.find((l) => l.id === id)!

  beforeEach(() => {
    fake.tables.account_members.push({ account_id: 'A', user_id: ME, full_name: 'Maya', account_role: 'admin' })
  })

  it('tells the new assignee about one lead, with a link to it', async () => {
    as(ME)
    expect((await patch({ ids: [L1], assignedTo: AGENT })).status).toBe(200)
    expect(notes()).toEqual([
      expect.objectContaining({
        account_id: 'A',
        user_id: AGENT,
        actor_user_id: ME,
        type: 'lead_assigned',
        lead_id: L1,
        title: 'Priya',
        body: 'Assigned by Maya',
      }),
    ])
  })

  it('counts only leads that changed hands in this workspace, and sends one notification for a batch', async () => {
    leadRow(L2).assigned_to = AGENT
    as(ME)
    await patch({ ids: [L1, L2, LB], assignedTo: AGENT })
    // L2 was already theirs and LB is another workspace's: only L1 changed.
    expect(notes()).toEqual([expect.objectContaining({ lead_id: L1, title: 'Priya' })])

    fake.tables.notifications = []
    leadRow(L1).assigned_to = null
    leadRow(L2).assigned_to = null
    as(ME)
    await patch({ ids: [L1, L2], assignedTo: AGENT })
    expect(notes()).toEqual([
      expect.objectContaining({ user_id: AGENT, type: 'lead_assigned', lead_id: null, title: '2 leads were assigned to you' }),
    ])
  })

  it('stays quiet when you assign to yourself, unassign, or the lead was already theirs', async () => {
    as(AGENT)
    await patch({ ids: [L1], assignedTo: AGENT })
    as(ME)
    await patch({ ids: [L1], assignedTo: null })
    leadRow(L2).assigned_to = AGENT
    as(ME)
    await patch({ ids: [L2], assignedTo: AGENT })
    expect(notes()).toEqual([])
  })
})

describe('GET /api/leads assignee filter', () => {
  it('filters by me, unassigned or a member', async () => {
    fake.tables.meta_leads.find((l) => l.id === L1)!.assigned_to = AGENT
    const ids = async (qs: string) => (await (await get(qs)).json()).leads.map((l: { id: string }) => l.id)
    h.getCurrentAccount.mockImplementationOnce(async () => ({ db: fake.db, accountId: 'A', userId: AGENT, role: 'agent' }))
    expect(await ids('assigned=me')).toEqual([L1])
    expect(await ids('assigned=none')).toEqual([L2])
    expect(await ids(`assigned=${AGENT}`)).toEqual([L1])
    expect((await get('assigned=bob')).status).toBe(400)
  })
})
