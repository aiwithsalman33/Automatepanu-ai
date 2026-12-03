import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), role: 'viewer' }))
vi.mock('@/lib/auth/account', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
}))

import { UnauthorizedError } from '@/lib/auth/account'
import { GET } from './route'

let fake: FakeDb
const REPORT = {
  from: '2026-11-01',
  to: '2026-11-07',
  currencies: ['INR'],
  totals: { spend: '100.50', impressions: 1000, clicks: 10, linkClicks: 5, leads: 2 },
  previous: { spend: 0, days: 0 },
  series: [],
  rows: [{ id: '5', name: 'Kitchen', spend: 100.5, impressions: 1000, clicks: 10, linkClicks: 5, leads: 2 }],
}

const req = (qs: string) => new Request(`http://app.test/api/meta/insights?${qs}`)
const VALID = 'from=2026-11-01&to=2026-11-07'

beforeEach(() => {
  fake = makeFakeDb(
    {
      meta_connections: [{ id: 'c', account_id: 'acc-1', status: 'connected' }],
      meta_ad_accounts: [
        { id: 'a1', account_id: 'acc-1', ad_account_id: 'act_1', name: 'Main', currency: 'INR', timezone_name: 'Asia/Kolkata', is_selected: true },
        { id: 'a2', account_id: 'acc-1', ad_account_id: 'act_2', name: 'Off', currency: 'INR', is_selected: false },
        { id: 'b1', account_id: 'acc-2', ad_account_id: 'act_9', name: 'Other tenant', is_selected: true },
      ],
    },
    { meta_ads_report: () => REPORT, meta_lead_quality: () => ({ '5': { crm: 4, replied: 2, deals: 1 } }) },
  )
  h.getCurrentAccount.mockImplementation(async () => ({
    supabase: fake.db,
    accountId: 'acc-1',
    userId: `u-${Math.random()}`,
    role: h.role,
  }))
})

describe('GET /api/meta/insights', () => {
  it('needs a signed-in member', async () => {
    h.getCurrentAccount.mockRejectedValueOnce(new UnauthorizedError())
    expect((await GET(req(VALID))).status).toBe(401)
  })

  it('400s on a bad query', async () => {
    expect((await GET(req('from=2026-11-07&to=2026-11-01'))).status).toBe(400)
    expect((await GET(req(`${VALID}&adAccount=evil`))).status).toBe(400)
    expect(fake.rpcCalls).toHaveLength(0)
  })

  it('returns the caller’s selected ad accounts and the report, scoped to their account', async () => {
    const res = await GET(req(`${VALID}&adAccount=act_1&level=adset&campaignId=5`))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.connection).toBe('connected')
    expect(body.adAccounts.map((a: { adAccountId: string }) => a.adAccountId)).toEqual(['act_1'])
    expect(body.report.totals.spend).toBe(100.5)
    expect(body.canSync).toBe(false)
    expect(fake.rpcCalls).toEqual([
      {
        fn: 'meta_ads_report',
        args: {
          p_account: 'acc-1',
          p_from: '2026-11-01',
          p_to: '2026-11-07',
          p_ad_account: 'act_1',
          p_level: 'adset',
          p_campaign_id: '5',
          p_adset_id: null,
        },
      },
      {
        fn: 'meta_lead_quality',
        args: {
          p_account: 'acc-1',
          p_from: '2026-11-01',
          p_to: '2026-11-07',
          p_tz: 'Asia/Kolkata',
          p_level: 'adset',
          p_campaign_id: '5',
          p_adset_id: null,
        },
      },
    ])
    // CRM lead quality joined onto the rows, plus a total.
    expect(body.report.rows[0].quality).toEqual({ crm: 4, replied: 2, deals: 1 })
    expect(body.report.qualityTotals).toEqual({ crm: 4, replied: 2, deals: 1 })
  })

  it('lets admins sync', async () => {
    h.role = 'admin'
    expect((await (await GET(req(VALID))).json()).canSync).toBe(true)
    h.role = 'viewer'
  })

  it('skips the report when Meta is not connected', async () => {
    fake.tables.meta_connections = []
    const body = await (await GET(req(VALID))).json()
    expect(body).toMatchObject({ connection: 'not_connected', report: null })
    expect(fake.rpcCalls).toHaveLength(0)
  })
})
