import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), requireRole: vi.fn(), role: 'admin' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))

import { ForbiddenError } from '@/lib/auth/account'
import { parseAssignmentSettings } from '@/lib/assignment/rules'
import { GET, PUT } from './route'

let fake: FakeDb
const ASHA = '11111111-1111-4111-8111-111111111111'
const RAVI = '22222222-2222-4222-8222-222222222222'
const VIEWER = '33333333-3333-4333-8333-333333333333'
const STRANGER = '44444444-4444-4444-8444-444444444444'

beforeEach(() => {
  h.role = 'admin'
  fake = makeFakeDb({
    account_members: [
      { account_id: 'A', user_id: ASHA, full_name: 'Asha', account_role: 'agent' },
      { account_id: 'A', user_id: RAVI, full_name: 'Ravi', account_role: 'admin' },
      { account_id: 'A', user_id: VIEWER, full_name: 'Vik', account_role: 'viewer' },
      { account_id: 'B', user_id: STRANGER, full_name: 'Other', account_role: 'owner' },
    ],
    assignment_rules: [
      { account_id: 'A', scope: 'leads', enabled: true, turn: 7 },
      { account_id: 'B', scope: 'contacts', enabled: true, turn: 3 },
    ],
    assignment_rule_members: [
      { account_id: 'A', scope: 'leads', user_id: ASHA, weight: 2 },
      { account_id: 'B', scope: 'contacts', user_id: STRANGER, weight: 1 },
    ],
  })
  const ctx = async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: h.role })
  h.getCurrentAccount.mockImplementation(ctx)
  h.requireRole.mockImplementation(ctx)
})

const put = (body: unknown, origin = 'http://app.test') =>
  PUT(
    new Request('http://app.test/api/settings/assignment', {
      method: 'PUT',
      headers: { host: 'app.test', origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('parseAssignmentSettings', () => {
  it('accepts known scopes with whole-number shares from 0 to 10', () => {
    expect(parseAssignmentSettings({ leads: { enabled: true, shares: [{ userId: ASHA, weight: 3 }] } })).toEqual({
      leads: { enabled: true, shares: [{ userId: ASHA, weight: 3 }] },
    })
    for (const bad of [
      null,
      [],
      {},
      { deals: { enabled: true, shares: [] } },
      { leads: { enabled: 'yes', shares: [] } },
      { leads: { enabled: true, shares: [{ userId: 'nope', weight: 1 }] } },
      { leads: { enabled: true, shares: [{ userId: ASHA, weight: 11 }] } },
      { leads: { enabled: true, shares: [{ userId: ASHA, weight: 1.5 }] } },
      { leads: { enabled: true, shares: [{ userId: ASHA, weight: 1 }, { userId: ASHA, weight: 2 }] } },
    ]) {
      expect(parseAssignmentSettings(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('GET /api/settings/assignment', () => {
  it("returns only this workspace's settings and assignable members", async () => {
    const body = await (await GET()).json()
    expect(body.settings).toEqual({
      leads: { enabled: true, shares: [{ userId: ASHA, weight: 2 }] },
      contacts: { enabled: false, shares: [] },
    })
    expect(body.members.map((m: { userId: string }) => m.userId)).toEqual([ASHA, RAVI])
    expect(body.canEdit).toBe(true)
  })

  it('lets agents look but not edit', async () => {
    h.role = 'agent'
    expect((await (await GET()).json()).canEdit).toBe(false)
  })
})

describe('PUT /api/settings/assignment', () => {
  it('is for admins and owners, same origin', async () => {
    const body = { contacts: { enabled: true, shares: [] } }
    expect((await put(body, 'https://evil.test')).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await put(body)).status).toBe(403)
    expect(h.requireRole).toHaveBeenLastCalledWith('admin')
  })

  it("saves the shares, keeps the rotation's place, and leaves other workspaces alone", async () => {
    const res = await put({
      leads: { enabled: true, shares: [{ userId: ASHA, weight: 1 }, { userId: RAVI, weight: 3 }] },
      contacts: { enabled: true, shares: [] },
    })
    expect(res.status).toBe(200)
    expect((await res.json()).settings.leads.shares).toEqual([
      { userId: ASHA, weight: 1 },
      { userId: RAVI, weight: 3 },
    ])
    expect(fake.tables.assignment_rules.find((r) => r.account_id === 'A' && r.scope === 'leads')).toMatchObject({ turn: 7 })
    expect(fake.tables.assignment_rules.find((r) => r.account_id === 'A' && r.scope === 'contacts')).toMatchObject({
      enabled: true,
    })
    expect(fake.tables.assignment_rules.find((r) => r.account_id === 'B')).toMatchObject({ enabled: true, turn: 3 })
    expect(fake.tables.assignment_rule_members.filter((m) => m.account_id === 'B')).toHaveLength(1)
  })

  it('refuses viewers and people from other workspaces in the rotation', async () => {
    for (const userId of [VIEWER, STRANGER]) {
      expect((await put({ leads: { enabled: true, shares: [{ userId, weight: 1 }] } })).status).toBe(400)
    }
    expect(fake.tables.assignment_rule_members.filter((m) => m.account_id === 'A')).toEqual([
      expect.objectContaining({ user_id: ASHA, weight: 2 }),
    ])
  })

  it('refuses turning a scope on with every share at 0, but allows saving it off', async () => {
    expect((await put({ leads: { enabled: true, shares: [{ userId: ASHA, weight: 0 }] } })).status).toBe(400)
    expect((await put({ leads: { enabled: false, shares: [{ userId: ASHA, weight: 0 }] } })).status).toBe(200)
  })

  it('rejects a malformed body', async () => {
    expect((await put({ leads: { enabled: true, shares: [{ userId: ASHA, weight: 20 }] } })).status).toBe(400)
  })
})
