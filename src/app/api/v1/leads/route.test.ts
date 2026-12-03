import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ requireApiKey: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.requireApiKey }))

import { ApiError } from '@/lib/api/v1/respond'
import { GET } from './route'

let fake: FakeDb
beforeEach(() => {
  fake = makeFakeDb({
    meta_leads: [
      { id: '11111111-1111-4111-8111-111111111111', account_id: 'A', leadgen_id: '1', status: 'new', created_time: '2026-12-02T10:00:00.000Z', full_name: 'Priya', form_id: '700', field_data: [{ secret: true }] },
      { id: '22222222-2222-4222-8222-222222222222', account_id: 'B', leadgen_id: '2', status: 'new', created_time: '2026-12-02T11:00:00.000Z', full_name: 'Other' },
    ],
    meta_lead_forms: [{ account_id: 'A', form_id: '700', name: 'Kitchen enquiry' }],
  })
  h.requireApiKey.mockReset().mockResolvedValue({ supabase: fake.db, accountId: 'A' })
})

const get = (qs = '') => GET(new Request(`http://app.test/api/v1/leads?${qs}`, { headers: { authorization: 'Bearer k' } }))

describe('GET /api/v1/leads', () => {
  it('needs the leads:read scope', async () => {
    h.requireApiKey.mockRejectedValueOnce(new ApiError('forbidden', "This API key is missing the 'leads:read' scope", 403))
    const res = await get()
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('forbidden')
    expect(h.requireApiKey).toHaveBeenCalledWith(expect.any(Request), 'leads:read')
  })

  it('returns only the key’s workspace in the public shape', async () => {
    const body = await (await get()).json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({ name: 'Priya', form_name: 'Kitchen enquiry', status: 'new' })
    expect(body.data[0]).not.toHaveProperty('field_data')
    expect(body.meta).toEqual({ next_cursor: null })
  })

  it('400s on a bad filter', async () => {
    expect((await get('status=hot')).status).toBe(400)
  })
})
