import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { makeFakeDb, type Tables } from './testing/fake-db'

const graph = vi.hoisted(() => ({ graphPaginate: vi.fn() }))
vi.mock('./graph', async (importActual) => ({
  ...(await importActual<typeof import('./graph')>()),
  graphPaginate: graph.graphPaginate,
}))

import { fetchCampaigns, storeCampaigns, syncCampaigns } from './campaigns'

const NOW = new Date('2026-12-04T10:00:00Z')
const EARLIER = '2026-12-01T10:00:00.000Z'
let tables: Tables
let db: DbClient

beforeEach(() => {
  graph.graphPaginate.mockReset()
  const fake = makeFakeDb({ meta_campaigns: [] })
  tables = fake.tables
  db = fake.db
})

describe('fetchCampaigns', () => {
  it('asks the ad account for its campaigns with the app secret proof', async () => {
    graph.graphPaginate.mockResolvedValue({ items: [], truncated: false })
    await fetchCampaigns('act_1', { accessToken: 'tok', appSecret: 'sec' })
    expect(graph.graphPaginate).toHaveBeenCalledWith(
      '/act_1/campaigns',
      expect.objectContaining({ accessToken: 'tok', appSecretProof: 'sec' }),
    )
    const query = graph.graphPaginate.mock.calls[0][1].query
    expect(query.fields).toEqual(expect.arrayContaining(['id', 'name', 'effective_status']))
  })
})

describe('storeCampaigns', () => {
  it('stores every campaign, paused ones included, for this workspace only', async () => {
    const n = await storeCampaigns({
      db,
      accountId: 'A',
      adAccountId: 'act_1',
      campaigns: [
        { id: '111', name: 'Running', status: 'ACTIVE', effective_status: 'ACTIVE' },
        { id: '222', name: 'Paused', status: 'PAUSED', effective_status: 'PAUSED', created_time: '2026-11-01T00:00:00+0000' },
        { id: 'not-a-number', name: 'junk' },
      ],
      complete: true,
      now: NOW,
    })
    expect(n).toBe(2)
    expect(tables.meta_campaigns.map((c) => [c.account_id, c.campaign_id, c.effective_status])).toEqual([
      ['A', '111', 'ACTIVE'],
      ['A', '222', 'PAUSED'],
    ])
    expect(tables.meta_campaigns[1].created_time).toBe('2026-11-01T00:00:00.000Z')
  })

  it('drops campaigns Meta no longer returns, but never another workspace’s or ad account’s', async () => {
    tables.meta_campaigns.push(
      { account_id: 'A', ad_account_id: 'act_1', campaign_id: '999', synced_at: EARLIER },
      { account_id: 'A', ad_account_id: 'act_2', campaign_id: '888', synced_at: EARLIER },
      { account_id: 'B', ad_account_id: 'act_1', campaign_id: '777', synced_at: EARLIER },
    )
    await storeCampaigns({ db, accountId: 'A', adAccountId: 'act_1', campaigns: [{ id: '111' }], complete: true, now: NOW })
    expect(tables.meta_campaigns.map((c) => c.campaign_id).sort()).toEqual(['111', '777', '888'])
  })

  it('keeps old campaigns when the list was cut short', async () => {
    tables.meta_campaigns.push({ account_id: 'A', ad_account_id: 'act_1', campaign_id: '999', synced_at: EARLIER })
    await storeCampaigns({ db, accountId: 'A', adAccountId: 'act_1', campaigns: [{ id: '111' }], complete: false, now: NOW })
    expect(tables.meta_campaigns.map((c) => c.campaign_id).sort()).toEqual(['111', '999'])
  })
})

describe('syncCampaigns', () => {
  it('never throws: a failed campaign list must not fail the insights sync', async () => {
    graph.graphPaginate.mockRejectedValue(new Error('boom'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      syncCampaigns({ db, accountId: 'A', adAccountId: 'act_1', auth: { accessToken: 'tok' }, now: NOW }),
    ).resolves.toBeNull()
    expect(warn).toHaveBeenCalled()
    expect(String(warn.mock.calls[0])).not.toContain('tok')
    warn.mockRestore()
  })
})
