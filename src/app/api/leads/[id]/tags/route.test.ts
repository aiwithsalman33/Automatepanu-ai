import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ requireRole: vi.fn(), role: 'agent' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))

import { ForbiddenError } from '@/lib/auth/account'
import { DELETE, POST } from './route'

let fake: FakeDb
const L1 = '11111111-1111-4111-8111-111111111111'
const L_NO_CONTACT = '22222222-2222-4222-8222-222222222222'
const LB = '33333333-3333-4333-8333-333333333333'
const TAG_A = '66666666-6666-4666-8666-666666666666'
const TAG_B = '77777777-7777-4777-8777-777777777777'
const TAG_C = '12121212-1212-4121-8121-121212121212'
const C1 = '88888888-8888-4888-8888-888888888888'
const CB = '99999999-9999-4999-8999-999999999999'

beforeEach(() => {
  h.role = 'agent'
  fake = makeFakeDb({
    meta_leads: [
      { id: L1, account_id: 'A', contact_id: C1 },
      { id: L_NO_CONTACT, account_id: 'A', contact_id: null },
      { id: LB, account_id: 'B', contact_id: CB },
    ],
    contacts: [
      { id: C1, account_id: 'A' },
      { id: CB, account_id: 'B' },
    ],
    tags: [
      { id: TAG_A, account_id: 'A', name: 'hot', color: '#f00' },
      { id: TAG_C, account_id: 'A', name: 'callback', color: null },
      { id: TAG_B, account_id: 'B', name: 'theirs', color: null },
    ],
    contact_tags: [{ id: 'ct-b', contact_id: CB, tag_id: TAG_B }],
  })
  h.requireRole.mockImplementation(async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role }))
})

const call = (method: 'POST' | 'DELETE', id: string, body: unknown, origin = 'http://app.test') => {
  const req = new Request(`http://app.test/api/leads/${id}/tags`, {
    method,
    headers: { host: 'app.test', origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const ctx = { params: Promise.resolve({ id }) }
  return method === 'POST' ? POST(req, ctx) : DELETE(req, ctx)
}
const tagsOn = (contactId: string) =>
  fake.tables.contact_tags.filter((ct) => ct.contact_id === contactId).map((ct) => ct.tag_id)

describe('POST /api/leads/:id/tags', () => {
  it('refuses cross-origin requests and viewers', async () => {
    expect((await call('POST', L1, { tagIds: [TAG_A] }, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await call('POST', L1, { tagIds: [TAG_A] })).status).toBe(403)
    expect(h.requireRole).toHaveBeenLastCalledWith('agent')
    expect(tagsOn(C1)).toEqual([])
  })

  it("adds the workspace's tags to the lead's contact and returns its tags", async () => {
    const res = await call('POST', L1, { tagIds: [TAG_A, TAG_C] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      added: 2,
      tags: [
        { id: TAG_C, name: 'callback', color: null },
        { id: TAG_A, name: 'hot', color: '#f00' },
      ],
    })
    expect(tagsOn(C1).sort()).toEqual([TAG_A, TAG_C].sort())
  })

  it("never touches another workspace's lead or tag", async () => {
    expect((await call('POST', LB, { tagIds: [TAG_A] })).status).toBe(404)
    expect((await call('POST', L1, { tagIds: [TAG_B] })).status).toBe(400)
    expect(tagsOn(C1)).toEqual([])
    expect(tagsOn(CB)).toEqual([TAG_B])
  })

  it('validates the id and the body', async () => {
    expect((await call('POST', 'nope', { tagIds: [TAG_A] })).status).toBe(404)
    for (const body of [{}, { tagIds: [] }, { tagIds: ['hot'] }, { newTags: 'vip' }, [TAG_A]]) {
      expect((await call('POST', L1, body)).status).toBe(400)
    }
  })

  it('says a lead without a contact cannot have tags', async () => {
    expect((await call('POST', L_NO_CONTACT, { tagIds: [TAG_A] })).status).toBe(409)
  })

  it('lets only admins and owners create a new tag', async () => {
    expect((await call('POST', L1, { newTags: ['VIP'] })).status).toBe(403)
    expect(fake.tables.tags.map((t) => t.name)).not.toContain('VIP')

    h.role = 'admin'
    const res = await call('POST', L1, { newTags: ['VIP', 'Hot'] })
    expect(res.status).toBe(200)
    const vip = fake.tables.tags.find((t) => t.name === 'VIP')!
    expect(vip).toMatchObject({ account_id: 'A' })
    expect(fake.tables.tags.filter((t) => String(t.name).toLowerCase() === 'hot')).toHaveLength(1)
    expect(tagsOn(C1).sort()).toEqual([TAG_A, vip.id].sort())
  })
})

describe('DELETE /api/leads/:id/tags', () => {
  beforeEach(() => {
    fake.tables.contact_tags.push({ id: 'ct-1', contact_id: C1, tag_id: TAG_A })
  })

  it("removes a tag from the lead's contact", async () => {
    const res = await call('DELETE', L1, { tagId: TAG_A })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ tags: [] })
    expect(tagsOn(C1)).toEqual([])
  })

  it("refuses viewers, another workspace's lead or tag, and a bad body", async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await call('DELETE', L1, { tagId: TAG_A })).status).toBe(403)
    expect((await call('DELETE', LB, { tagId: TAG_B })).status).toBe(404)
    expect((await call('DELETE', L1, { tagId: TAG_B })).status).toBe(400)
    expect((await call('DELETE', L1, { tagId: 'hot' })).status).toBe(400)
    expect(tagsOn(C1)).toEqual([TAG_A])
    expect(tagsOn(CB)).toEqual([TAG_B])
  })
})
