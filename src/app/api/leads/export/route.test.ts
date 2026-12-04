import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ requireRole: vi.fn() }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}))

import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'
import { GET } from './route'

let fake: FakeDb
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const LB = '33333333-3333-4333-8333-333333333333'
const AGENT = '44444444-4444-4444-8444-444444444444'

const lead = (id: string, account: string, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: account,
  leadgen_id: '9001',
  status: 'new',
  created_time: '2026-12-01T10:00:00.000Z',
  full_name: 'Lead',
  phone: '+919800000000',
  form_id: '700',
  campaign_id: '2385001',
  campaign_name: 'Kitchen',
  source: 'webhook',
  is_organic: false,
  answers: [],
  ...extra,
})

beforeEach(() => {
  fake = makeFakeDb({
    meta_leads: [
      lead(L1, 'A', { full_name: 'Priya', created_time: '2026-12-02T10:00:00.000Z', assigned_to: AGENT }),
      lead(L2, 'A', { full_name: '=HYPERLINK("x")', status: 'contacted' }),
      lead(LB, 'B', { full_name: 'Other tenant' }),
    ],
    meta_lead_forms: [{ account_id: 'A', form_id: '700', name: 'Kitchen enquiry' }],
    account_members: [{ account_id: 'A', user_id: AGENT, full_name: 'Asha' }],
  })
  h.requireRole.mockImplementation(async () => ({ db: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: 'agent' }))
})

const get = (qs = '') => GET(new Request(`http://app.test/api/leads/export?${qs}`))

describe('GET /api/leads/export', () => {
  it('needs an agent or above', async () => {
    h.requireRole.mockRejectedValueOnce(new UnauthorizedError())
    expect((await get()).status).toBe(401)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await get()).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('agent')
  })

  it('validates the format, filters and ids', async () => {
    for (const qs of ['format=pdf', 'status=hot', 'ids=nope', `ids=${Array(501).fill(L1).map((x, i) => x.slice(0, -3) + String(i).padStart(3, '0')).join(',')}`]) {
      expect((await get(qs)).status, qs).toBe(400)
    }
  })

  it('exports only the caller’s leads as CSV, newest first, formula-safe', async () => {
    const res = await get('format=csv&tz=UTC')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"$/)
    expect(res.headers.get('x-export-rows')).toBe('2')
    const text = await res.text()
    const lines = text.replace(/^﻿/, '').trim().split('\r\n')
    expect(lines[0].startsWith('Created,Name,Phone,Email')).toBe(true)
    expect(lines[1]).toContain('Priya')
    expect(lines[1]).toContain('Asha')
    expect(lines[1]).toContain('Kitchen enquiry')
    expect(lines[2]).toContain(`"'=HYPERLINK(""x"")"`)
    expect(text).not.toContain('Other tenant')
  })

  it('applies the filters and the selection', async () => {
    const filtered = await (await get('format=csv&status=contacted')).text()
    expect(filtered).not.toContain('Priya')
    const selected = await get(`format=csv&ids=${L1},${LB}`)
    expect(selected.headers.get('x-export-rows')).toBe('1') // LB belongs to another workspace
    expect(await selected.text()).toContain('Priya')
  })

  it('walks past one batch of 1000 rows', async () => {
    const base = Date.parse('2026-11-01T00:00:00.000Z')
    for (let i = 0; i < 1203; i++) {
      const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`
      fake.tables.meta_leads.push(lead(id, 'A', { created_time: new Date(base + i * 60_000).toISOString() }))
    }
    const res = await get('format=csv')
    expect(res.headers.get('x-export-rows')).toBe('1205')
    expect(res.headers.get('x-export-truncated')).toBeNull()
  })

  it('exports Excel', async () => {
    const res = await get('format=xlsx')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(res.headers.get('content-disposition')).toMatch(/\.xlsx"$/)
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]) // a zip
    expect(new TextDecoder().decode(bytes)).toContain('Priya')
  })
})
