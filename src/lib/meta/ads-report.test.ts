import { describe, expect, it } from 'vitest'
import {
  attributionKey,
  costPerDeal,
  derive,
  mergeLeadQuality,
  normalizeReport,
  parseAdsQuery,
  presetRange,
  qualityRate,
  sortRows,
  sumRows,
  type AdsRow,
} from './ads-report'

const q = (s: string) => parseAdsQuery(new URLSearchParams(s))

describe('parseAdsQuery', () => {
  it('accepts a valid query and defaults to campaigns across all accounts', () => {
    expect(q('from=2026-11-01&to=2026-11-30')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      adAccount: null,
      level: 'campaign',
      campaignId: null,
      adsetId: null,
    })
    expect(q('from=2026-11-01&to=2026-11-30&adAccount=act_123&level=ad&campaignId=9&adsetId=8')).toMatchObject({
      adAccount: 'act_123',
      level: 'ad',
      campaignId: '9',
      adsetId: '8',
    })
    expect(q('from=2026-11-01&to=2026-11-01&adAccount=all')?.adAccount).toBeNull()
  })

  it('rejects bad dates, reversed or huge ranges, and odd ids', () => {
    for (const s of [
      'from=2026-11-01',
      'from=2026-13-01&to=2026-13-02',
      'from=2026-11-30&to=2026-11-01',
      'from=2025-01-01&to=2026-11-30',
      'from=2026-11-01&to=2026-11-30&adAccount=123',
      'from=2026-11-01&to=2026-11-30&level=account',
      "from=2026-11-01&to=2026-11-30&campaignId=1'or'1",
      'from=2026-11-01&to=2026-11-30&adsetId=abc',
    ]) {
      expect(q(s), s).toBeNull()
    }
  })
})

describe('presetRange', () => {
  it('covers the last N days including today', () => {
    expect(presetRange(7, new Date(2026, 11, 3, 15))).toEqual({ from: '2026-11-27', to: '2026-12-03' })
    expect(presetRange(1, new Date(2026, 0, 1))).toEqual({ from: '2026-01-01', to: '2026-01-01' })
  })
})

describe('derive', () => {
  it('computes rates and unit costs, null when the base is zero', () => {
    expect(derive({ spend: 500, impressions: 10_000, clicks: 200, leads: 25 })).toEqual({
      ctr: 0.02,
      cpc: 2.5,
      cpm: 50,
      cpl: 20,
    })
    expect(derive({ spend: 0, impressions: 0, clicks: 0, leads: 0 })).toEqual({ ctr: null, cpc: null, cpm: null, cpl: null })
  })
})

const row = (id: string, spend: number, leads: number, name: string | null = id): AdsRow => ({
  id,
  name,
  parentName: null,
  campaignId: null,
  adsetId: null,
  adAccountId: 'act_1',
  spend,
  impressions: 1000,
  clicks: 10,
  linkClicks: 5,
  leads,
})

describe('sortRows / sumRows', () => {
  const rows = [row('a', 100, 10, 'beta'), row('b', 300, 0, 'Alpha'), row('c', 200, 4, null)]

  it('sorts by money, name, and derived columns with blanks last', () => {
    expect(sortRows(rows, 'spend', 'desc').map((r) => r.id)).toEqual(['b', 'c', 'a'])
    expect(sortRows(rows, 'name', 'asc').map((r) => r.id)).toEqual(['b', 'a', 'c'])
    // CPL: a = 10, c = 50, b = no leads → always last
    expect(sortRows(rows, 'cpl', 'asc').map((r) => r.id)).toEqual(['a', 'c', 'b'])
    expect(sortRows(rows, 'cpl', 'desc').map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })

  it('does not mutate and sums every additive column', () => {
    sortRows(rows, 'spend', 'asc')
    expect(rows[0].id).toBe('a')
    expect(sumRows(rows)).toEqual({ spend: 600, impressions: 3000, clicks: 30, linkClicks: 15, leads: 14 })
  })
})

describe('normalizeReport', () => {
  it('turns numeric strings from Postgres into numbers and fills gaps', () => {
    const r = normalizeReport({
      from: '2026-11-01',
      totals: { spend: '1234.50', impressions: '100', clicks: 3, leads: '2' },
      previous: { spend: '10', days: '7' },
      series: [{ date: '2026-11-01', spend: '1.5', leads: null }],
      rows: [{ id: '1', name: 'C', spend: '9.99', adsetId: '5' }],
      currencies: ['INR'],
    })
    expect(r.totals).toEqual({ spend: 1234.5, impressions: 100, clicks: 3, linkClicks: 0, leads: 2 })
    expect(r.previous).toMatchObject({ spend: 10, days: 7 })
    expect(r.series[0]).toEqual({ date: '2026-11-01', spend: 1.5, impressions: 0, clicks: 0, leads: 0 })
    expect(r.rows[0]).toMatchObject({ id: '1', spend: 9.99, adsetId: '5', campaignId: null })
    expect(r.attribution).toEqual([])
    expect(normalizeReport(null).rows).toEqual([])
  })
})

describe('attributionKey', () => {
  it('maps known settings and never 7d_view / 28d_view', () => {
    expect(attributionKey('7d_click_1d_view')).toBe('7d_click_1d_view')
    expect(attributionKey('mixed')).toBe('mixed')
    expect(attributionKey('28d_view')).toBe('other')
    expect(attributionKey(null)).toBe('unknown')
  })
})

describe('lead quality', () => {
  const report = (ids: string[]) =>
    ({ rows: ids.map((id) => ({ id, name: id })), currencies: ['INR'] }) as unknown as Parameters<typeof mergeLeadQuality>[0]

  it('joins CRM leads, WhatsApp replies and deals onto each row, with totals', () => {
    const out = mergeLeadQuality(report(['1', '2', '3']), {
      '1': { crm: 4, replied: 2, deals: 1 },
      '2': { crm: '3', replied: 0, deals: 0 },
    })
    expect(out.rows.map((r) => r.quality)).toEqual([
      { crm: 4, replied: 2, deals: 1 },
      { crm: 3, replied: 0, deals: 0 },
      { crm: 0, replied: 0, deals: 0 },
    ])
    expect(out.qualityTotals).toEqual({ crm: 7, replied: 2, deals: 1 })
  })

  it('treats garbage as no quality data', () => {
    expect(mergeLeadQuality(report(['1']), null).qualityTotals).toEqual({ crm: 0, replied: 0, deals: 0 })
    expect(mergeLeadQuality(report(['1']), [1, 2]).rows[0].quality).toEqual({ crm: 0, replied: 0, deals: 0 })
  })

  it('rates deals per CRM lead and spend per deal', () => {
    expect(qualityRate({ crm: 4, replied: 2, deals: 1 })).toBe(0.25)
    expect(qualityRate({ crm: 0, replied: 0, deals: 0 })).toBeNull()
    expect(costPerDeal(1000, { crm: 4, replied: 2, deals: 2 })).toBe(500)
    expect(costPerDeal(1000, { crm: 4, replied: 2, deals: 0 })).toBeNull()
    expect(costPerDeal(1000, null)).toBeNull()
  })
})
