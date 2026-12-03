import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), requireRole: vi.fn() }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
  requireRole: h.requireRole,
}))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fake.db }))

import { ForbiddenError } from '@/lib/auth/account'
import { GET, PUT } from './route'

let fake: FakeDb
beforeEach(() => {
  fake = makeFakeDb({
    meta_lead_forms: [
      {
        account_id: 'A',
        form_id: '700',
        page_id: '111',
        name: 'Kitchen',
        questions: [{ key: 'full_name', type: 'FULL_NAME' }, { key: 'budget', label: 'Budget?' }],
        field_mapping: { budget: 'ignore' },
      },
      { account_id: 'B', form_id: '800', page_id: '222', name: 'Other', questions: [{ key: 'x' }], field_mapping: {} },
    ],
  })
  h.getCurrentAccount.mockResolvedValue({ supabase: fake.db, accountId: 'A', userId: 'u', role: 'viewer' })
  h.requireRole.mockImplementation(async () => ({ supabase: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: 'admin' }))
})

const put = (body: unknown) =>
  PUT(
    new Request('http://app.test/api/meta/lead-forms', {
      method: 'PUT',
      headers: { host: 'app.test', origin: 'http://app.test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

describe('/api/meta/lead-forms', () => {
  it('lists the caller’s forms with each question’s target', async () => {
    const body = await (await GET()).json()
    expect(body.canManage).toBe(false)
    expect(body.forms).toHaveLength(1)
    expect(body.forms[0].questions).toEqual([
      { key: 'full_name', label: null, type: 'FULL_NAME', target: 'name', isDefault: true },
      { key: 'budget', label: 'Budget?', type: null, target: 'ignore', isDefault: false },
    ])
  })

  it('saves a mapping for admins, keeping only real questions and valid targets', async () => {
    const res = await put({ formId: '700', mapping: { budget: 'custom', full_name: 'email', ghost: 'name', x: 'nope' } })
    expect(await res.json()).toEqual({ ok: true, mapping: { budget: 'custom', full_name: 'email' } })
    expect(h.requireRole).toHaveBeenCalledWith('admin')
  })

  it('cannot touch another workspace’s form, and refuses non-admins', async () => {
    expect((await put({ formId: '800', mapping: { x: 'name' } })).status).toBe(404)
    expect(fake.tables.meta_lead_forms[1].field_mapping).toEqual({})
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await put({ formId: '700', mapping: {} })).status).toBe(403)
    expect((await put({ formId: 'abc', mapping: {} })).status).toBe(400)
  })
})
