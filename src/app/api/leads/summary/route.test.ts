import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn() }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
}))

import { GET } from './route'

const NOW = new Date('2026-12-03T12:00:00Z')
const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()
const REPORT = (currencies: string[]) => ({
  from: '2026-11-27',
  to: '2026-12-03',
  currencies,
  totals: { spend: 900, impressions: 1, clicks: 1, linkClicks: 1, leads: 3 },
  previous: { spend: 0, days: 0 },
  series: [],
  rows: [],
})

let fake: FakeDb
let currencies = ['INR']
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  currencies = ['INR']
  fake = makeFakeDb(
    {
      meta_connections: [{ account_id: 'A', status: 'connected' }],
      meta_leads: [
        { id: 'l1', account_id: 'A', status: 'new', created_time: ago(1), replied_at: ago(0.5), full_name: 'Priya' },
        { id: 'l2', account_id: 'A', status: 'contacted', created_time: ago(30), replied_at: null, full_name: 'Ravi' },
        { id: 'l3', account_id: 'A', status: 'new', created_time: ago(24 * 10), replied_at: null, full_name: 'Old' },
        { id: 'lB', account_id: 'B', status: 'new', created_time: ago(1), replied_at: ago(1), full_name: 'Other' },
      ],
    },
    { meta_ads_report: () => REPORT(currencies) },
  )
  h.getCurrentAccount.mockImplementation(async () => ({ supabase: fake.db, accountId: 'A', userId: `u-${Math.random()}`, role: 'viewer' }))
})

const get = (qs = 'tz=UTC') => GET(new Request(`http://app.test/api/leads/summary?${qs}`))

describe('GET /api/leads/summary', () => {
  it("counts the caller's leads: today, this week vs last, still new, replied", async () => {
    const body = await (await get()).json()
    expect(body).toMatchObject({ connected: true, today: 1, last7: 2, prev7: 1, newCount: 2, replied7: 1 })
    expect(body.latest.map((l: { id: string }) => l.id)).toEqual(['l1', 'l2', 'l3'])
  })

  it('works out cost per lead from the week of ad spend', async () => {
    const body = await (await get()).json()
    expect(body.costPerLead).toEqual({ value: 300, currency: 'INR' })
    expect(fake.rpcCalls[0]).toMatchObject({ fn: 'meta_ads_report', args: { p_account: 'A', p_from: '2026-11-27', p_to: '2026-12-03' } })
  })

  it('leaves cost per lead out when ad accounts mix currencies', async () => {
    currencies = ['INR', 'USD']
    expect((await (await get()).json()).costPerLead).toBeNull()
  })

  it('falls back to UTC for an unknown time zone', async () => {
    expect((await get('tz=Mars/Base')).status).toBe(200)
  })
})
