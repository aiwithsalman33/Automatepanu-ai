import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { encrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from './graph'
import { makeFakeDb, type Row, type Tables } from './testing/fake-db'

vi.mock('@/lib/db/server', () => ({ serviceDb: () => fakeDb }))

const insightMocks = vi.hoisted(() => ({ fetchInsights: vi.fn() }))
vi.mock('./insights', async (importActual) => ({
  ...(await importActual<typeof import('./insights')>()),
  fetchInsights: insightMocks.fetchInsights,
}))
const campaignMocks = vi.hoisted(() => ({ syncCampaigns: vi.fn(async () => 0) }))
vi.mock('./campaigns', () => ({ syncCampaigns: campaignMocks.syncCampaigns }))

import {
  addDays,
  claimAdAccount,
  dateIn,
  findDueAdAccounts,
  markAccountDue,
  runInsightsSync,
  storeInsights,
  syncAdAccount,
  syncRange,
  type DueAdAccount,
} from './insights-sync'

let tables: Tables
let fakeDb: DbClient

const NOW = new Date('2026-12-03T06:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()

function adAccount(accountId: string, adAccountId: string, extra: Row = {}): Row {
  return {
    id: `ad-${accountId}-${adAccountId}`,
    account_id: accountId,
    ad_account_id: adAccountId,
    timezone_name: 'Asia/Kolkata',
    is_selected: true,
    insights_synced_at: null,
    insights_backfilled_at: null,
    insights_sync_started_at: null,
    insights_sync_error: null,
    ...extra,
  }
}

const conn = (accountId: string, status = 'connected'): Row => ({
  id: `conn-${accountId}`,
  account_id: accountId,
  access_token: encrypt(`token-${accountId}`),
  status,
  token_type: 'system_user',
  scopes: [],
})

const metaRow = (adId: string, date: string, spend = '10') => ({
  ad_id: adId,
  ad_name: `Ad ${adId}`,
  campaign_id: 'c1',
  adset_id: 's1',
  account_currency: 'INR',
  spend,
  impressions: '100',
  clicks: '5',
  actions: [{ action_type: 'lead', value: '1' }],
  date_start: date,
})

const usage = (maxUtilPct = 10) => ({ maxUtilPct, regainAccessMinutes: 0 })

beforeEach(() => {
  const fake = makeFakeDb({ meta_connections: [], meta_ad_accounts: [], meta_insights_daily: [] })
  tables = fake.tables
  fakeDb = fake.db
  insightMocks.fetchInsights.mockReset()
})

describe('dates', () => {
  it('reads "today" in the ad account’s time zone', () => {
    // 2026-12-02 20:00 UTC is already 3 December in India.
    expect(dateIn('Asia/Kolkata', new Date('2026-12-02T20:00:00Z'))).toBe('2026-12-03')
    expect(dateIn('America/Los_Angeles', new Date('2026-12-02T20:00:00Z'))).toBe('2026-12-02')
    expect(dateIn('Not/AZone', new Date('2026-12-02T20:00:00Z'))).toBe('2026-12-02')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('backfills 90 days the first time, then re-reads the last 3', () => {
    expect(syncRange({ timezone_name: 'UTC', insights_backfilled_at: null }, NOW)).toEqual({
      range: { since: '2026-09-05', until: '2026-12-03' },
      backfill: true,
    })
    expect(syncRange({ timezone_name: 'UTC', insights_backfilled_at: hoursAgo(5) }, NOW)).toEqual({
      range: { since: '2026-12-01', until: '2026-12-03' },
      backfill: false,
    })
  })
})

describe('findDueAdAccounts', () => {
  it('returns never-synced and stale accounts of connected workspaces, oldest first', async () => {
    tables.meta_connections.push(conn('A'), conn('B', 'error'))
    tables.meta_ad_accounts.push(
      adAccount('A', 'act_1', { insights_synced_at: hoursAgo(3) }),
      adAccount('A', 'act_2'),
      adAccount('A', 'act_3', { insights_synced_at: hoursAgo(1) }), // fresh
      adAccount('A', 'act_4', { is_selected: false }),
      adAccount('A', 'act_5', { insights_sync_started_at: hoursAgo(0.05) }), // someone is on it
      adAccount('A', 'act_6', { insights_sync_started_at: hoursAgo(1) }), // abandoned claim
      adAccount('B', 'act_7'), // workspace connection broken
    )
    const due = await findDueAdAccounts(10, NOW)
    expect(due.map((d) => d.ad_account_id)).toEqual(['act_2', 'act_6', 'act_1'])
    expect((await findDueAdAccounts(1, NOW)).map((d) => d.ad_account_id)).toEqual(['act_2'])
  })

  it('can be limited to one workspace', async () => {
    tables.meta_connections.push(conn('A'), conn('C'))
    tables.meta_ad_accounts.push(adAccount('A', 'act_1'), adAccount('C', 'act_2'))
    expect((await findDueAdAccounts(10, NOW, fakeDb, 'C')).map((d) => d.account_id)).toEqual(['C'])
  })
})

describe('syncAdAccount', () => {
  it('stores rows for its own workspace and marks the backfill done', async () => {
    tables.meta_connections.push(conn('A'))
    tables.meta_ad_accounts.push(adAccount('A', 'act_1'))
    insightMocks.fetchInsights.mockResolvedValue({
      rows: [metaRow('1', '2026-12-01'), metaRow('2', '2026-12-02'), { date_start: '2026-12-02' }],
      usage: usage(),
      truncated: false,
    })
    const acct = tables.meta_ad_accounts[0] as unknown as DueAdAccount
    const out = await syncAdAccount(acct, { now: NOW })

    expect(out).toMatchObject({ ok: true, rows: 2, backfill: true })
    // The campaign list is refreshed for the same workspace and ad account.
    expect(campaignMocks.syncCampaigns).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'A', adAccountId: 'act_1' }),
    )
    expect(insightMocks.fetchInsights).toHaveBeenCalledWith(
      'act_1',
      { since: '2026-09-05', until: '2026-12-03' },
      expect.objectContaining({ accessToken: 'token-A' }),
      undefined,
    )
    expect(tables.meta_insights_daily).toHaveLength(2)
    expect(tables.meta_insights_daily.every((r) => r.account_id === 'A' && r.ad_account_id === 'act_1')).toBe(true)
    expect(tables.meta_ad_accounts[0]).toMatchObject({
      insights_synced_at: NOW.toISOString(),
      insights_backfilled_at: NOW.toISOString(),
      insights_sync_started_at: null,
      insights_sync_error: null,
    })
  })

  it('records a readable error and retries in about 15 minutes', async () => {
    tables.meta_connections.push(conn('A'))
    tables.meta_ad_accounts.push(adAccount('A', 'act_1', { insights_sync_started_at: NOW.toISOString() }))
    insightMocks.fetchInsights.mockRejectedValue(new MetaApiError('User request limit reached', { code: 17, httpStatus: 400 }))
    const out = await syncAdAccount(tables.meta_ad_accounts[0] as unknown as DueAdAccount, { now: NOW })
    expect(out).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(out.usage.maxUtilPct).toBe(100)
    const row = tables.meta_ad_accounts[0]
    expect(row.insights_sync_error).toBe('rate_limited')
    expect(row.insights_sync_started_at).toBeNull()
    // due again 15 min from now: synced_at = now - 2h + 15m
    expect(Date.parse(String(row.insights_synced_at))).toBe(NOW.getTime() - 2 * 3600_000 + 15 * 60_000)
  })

  it('does nothing without a connection', async () => {
    tables.meta_ad_accounts.push(adAccount('A', 'act_1'))
    const out = await syncAdAccount(tables.meta_ad_accounts[0] as unknown as DueAdAccount, { now: NOW })
    expect(out).toMatchObject({ ok: false, error: 'not_connected' })
    expect(insightMocks.fetchInsights).not.toHaveBeenCalled()
  })
})

describe('storeInsights', () => {
  const range = { since: '2026-12-01', until: '2026-12-03' }
  const cached = (account: string, adId: string, date: string): Row => ({
    id: `${account}-${adId}-${date}`,
    account_id: account,
    ad_account_id: 'act_1',
    ad_id: adId,
    date,
    spend: 5,
  })

  it('removes cached rows Meta no longer reports, only in range and only for this workspace', async () => {
    tables.meta_insights_daily.push(
      cached('A', 'old', '2026-12-02'), // gone from Meta → removed
      cached('A', 'old', '2026-11-20'), // outside range → kept
      cached('B', 'old', '2026-12-02'), // other workspace → kept
    )
    await storeInsights({
      accountId: 'A',
      adAccountId: 'act_1',
      range,
      complete: true,
      rows: [
        {
          account_id: 'A', ad_account_id: 'act_1', date: '2026-12-02', ad_id: 'new', ad_name: null,
          campaign_id: null, campaign_name: null, adset_id: null, adset_name: null, currency: 'INR',
          spend: 1, impressions: 1, clicks: 0, link_clicks: 0, leads: 0, actions: [], attribution_setting: null,
        },
      ],
    })
    expect(tables.meta_insights_daily.map((r) => `${r.account_id}:${r.ad_id}:${r.date}`).sort()).toEqual([
      'A:new:2026-12-02',
      'A:old:2026-11-20',
      'B:old:2026-12-02',
    ])
  })

  it('keeps everything when the fetch was cut short', async () => {
    tables.meta_insights_daily.push(cached('A', 'old', '2026-12-02'))
    await storeInsights({ accountId: 'A', adAccountId: 'act_1', range, complete: false, rows: [] })
    expect(tables.meta_insights_daily).toHaveLength(1)
  })
})

describe('claimAdAccount', () => {
  it('takes a free or abandoned row once, never one another tick holds', async () => {
    tables.meta_ad_accounts.push(
      adAccount('A', 'act_1'),
      adAccount('A', 'act_2', { insights_sync_started_at: hoursAgo(1) }),
      adAccount('A', 'act_3', { insights_sync_started_at: hoursAgo(0.05) }),
    )
    const [free, abandoned, held] = tables.meta_ad_accounts as unknown as DueAdAccount[]
    expect(await claimAdAccount(free, NOW, fakeDb)).toBe(true)
    expect(await claimAdAccount(free, NOW, fakeDb)).toBe(false) // a second tick loses
    expect(await claimAdAccount(abandoned, NOW, fakeDb)).toBe(true)
    expect(await claimAdAccount(held, NOW, fakeDb)).toBe(false)
    expect(tables.meta_ad_accounts[0].insights_sync_started_at).toBe(NOW.toISOString())
  })

  it("never claims another workspace's row", async () => {
    tables.meta_ad_accounts.push(adAccount('A', 'act_1'))
    const row = { ...(tables.meta_ad_accounts[0] as unknown as DueAdAccount), account_id: 'B' }
    expect(await claimAdAccount(row, NOW, fakeDb)).toBe(false)
  })
})

describe('runInsightsSync', () => {
  it('claims each due account once and stops when Meta says slow down', async () => {
    tables.meta_connections.push(conn('A'))
    tables.meta_ad_accounts.push(adAccount('A', 'act_1'), adAccount('A', 'act_2'), adAccount('A', 'act_3'))
    insightMocks.fetchInsights
      .mockResolvedValueOnce({ rows: [], usage: usage(80), truncated: false })
      .mockResolvedValue({ rows: [], usage: usage(), truncated: false })
    const out = await runInsightsSync({ limit: 3, now: NOW })
    expect(out).toHaveLength(1)
    expect(insightMocks.fetchInsights).toHaveBeenCalledTimes(1)
  })

  it('markAccountDue only touches the given workspace', async () => {
    tables.meta_ad_accounts.push(
      adAccount('A', 'act_1', { insights_synced_at: hoursAgo(1) }),
      adAccount('B', 'act_2', { insights_synced_at: hoursAgo(1) }),
    )
    await markAccountDue('A')
    expect(tables.meta_ad_accounts.map((a) => a.insights_synced_at === null)).toEqual([true, false])
  })
})
