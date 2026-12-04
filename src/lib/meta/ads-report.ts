/**
 * Shapes and pure helpers for the Ads page: query parsing (server) and
 * derived metrics (both sides). No I/O, safe to import in the browser.
 */

export const ADS_LEVELS = ['campaign', 'adset', 'ad'] as const
export type AdsLevel = (typeof ADS_LEVELS)[number]

export const ADS_PRESETS = [7, 14, 30, 90] as const
export type AdsPreset = (typeof ADS_PRESETS)[number]

export interface AdsTotals {
  spend: number
  impressions: number
  clicks: number
  linkClicks: number
  leads: number
}

export interface AdsSeriesPoint {
  date: string
  spend: number
  impressions: number
  clicks: number
  leads: number
}

export interface AdsRow extends AdsTotals {
  id: string
  name: string | null
  parentName: string | null
  campaignId: string | null
  adsetId: string | null
  adAccountId: string
  /** Campaign rows: Meta's effective status (ACTIVE, PAUSED…), when the campaign list has it. */
  status?: string | null
  /** CRM outcome of this row's Meta leads (Leads page statuses); null until merged. */
  quality?: LeadQuality | null
}

/**
 * What became of the leads in the CRM: crm = captured, replied = wrote back
 * on WhatsApp, deals = a deal was opened for the contact.
 */
export interface LeadQuality {
  crm: number
  replied: number
  deals: number
}

export interface AdsReport {
  from: string
  to: string
  previousFrom: string
  previousTo: string
  currencies: string[]
  attribution: string[]
  totals: AdsTotals
  previous: AdsTotals & { days: number }
  series: AdsSeriesPoint[]
  rows: AdsRow[]
  rowsTruncated: boolean
  /** Sum of the rows' lead quality (only set after mergeLeadQuality). */
  qualityTotals?: LeadQuality | null
}

export interface AdsAdAccount {
  adAccountId: string
  name: string | null
  currency: string | null
  timezoneName: string | null
  syncedAt: string | null
  backfilledAt: string | null
  syncError: string | null
}

export interface AdsResponse {
  connection: 'not_connected' | 'pending' | 'connected' | 'error' | 'disconnected'
  adAccounts: AdsAdAccount[]
  report: AdsReport | null
  canSync: boolean
}

export interface AdsQuery {
  from: string
  to: string
  adAccount: string | null
  level: AdsLevel
  campaignId: string | null
  adsetId: string | null
}

const YMD = /^\d{4}-\d{2}-\d{2}$/
const MAX_RANGE_DAYS = 400

function validDate(s: string | null): s is string {
  return !!s && YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

/** Validate the Ads page query string; null when it's not acceptable. */
export function parseAdsQuery(params: URLSearchParams): AdsQuery | null {
  const from = params.get('from')
  const to = params.get('to')
  if (!validDate(from) || !validDate(to)) return null
  const days = daysBetween(from, to)
  if (days < 1 || days > MAX_RANGE_DAYS) return null

  const rawAccount = params.get('adAccount')
  const adAccount = !rawAccount || rawAccount === 'all' ? null : rawAccount
  if (adAccount && !/^act_\d+$/.test(adAccount)) return null

  const rawLevel = params.get('level') ?? 'campaign'
  if (!(ADS_LEVELS as readonly string[]).includes(rawLevel)) return null

  const campaignId = params.get('campaignId') || null
  if (campaignId && !/^\d+$/.test(campaignId)) return null

  const adsetId = params.get('adsetId') || null
  if (adsetId && !/^\d+$/.test(adsetId)) return null

  return { from, to, adAccount, level: rawLevel as AdsLevel, campaignId, adsetId }
}

/** Last `days` days ending today, as YYYY-MM-DD (local calendar). */
export function presetRange(days: number, today = new Date()): { from: string; to: string } {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const start = new Date(end)
  start.setDate(end.getDate() - (days - 1))
  const ymd = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return { from: ymd(start), to: ymd(end) }
}

export interface DerivedMetrics {
  /** clicks / impressions (0–1), null when no impressions. */
  ctr: number | null
  /** spend / clicks */
  cpc: number | null
  /** spend per 1000 impressions */
  cpm: number | null
  /** spend / leads (cost per lead) */
  cpl: number | null
}

const div = (a: number, b: number): number | null => (b > 0 ? a / b : null)

export function derive(t: Pick<AdsTotals, 'spend' | 'impressions' | 'clicks' | 'leads'>): DerivedMetrics {
  return {
    ctr: div(t.clicks, t.impressions),
    cpc: div(t.spend, t.clicks),
    cpm: t.impressions > 0 ? (t.spend / t.impressions) * 1000 : null,
    cpl: div(t.spend, t.leads),
  }
}

export type SortKey = 'name' | 'spend' | 'impressions' | 'clicks' | 'ctr' | 'cpc' | 'leads' | 'cpl' | 'quality'

/** Sort table rows; derived columns sort with "no value" last either way. */
export function sortRows(rows: readonly AdsRow[], key: SortKey, dir: 'asc' | 'desc'): AdsRow[] {
  const value = (r: AdsRow): number | string | null => {
    if (key === 'name') return (r.name ?? r.id).toLocaleLowerCase()
    if (key === 'ctr' || key === 'cpc' || key === 'cpl') return derive(r)[key]
    if (key === 'quality') return qualityRate(r.quality)
    return r[key]
  }
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const va = value(a)
    const vb = value(b)
    if (va === null && vb === null) return 0
    if (va === null) return 1
    if (vb === null) return -1
    if (typeof va === 'string' && typeof vb === 'string') return va.localeCompare(vb) * sign
    return ((va as number) - (vb as number)) * sign
  })
}

/** Sum of rows (for the table's totals line). */
export function sumRows(rows: readonly AdsTotals[]): AdsTotals {
  return rows.reduce<AdsTotals>(
    (acc, r) => ({
      spend: acc.spend + r.spend,
      impressions: acc.impressions + r.impressions,
      clicks: acc.clicks + r.clicks,
      linkClicks: acc.linkClicks + r.linkClicks,
      leads: acc.leads + r.leads,
    }),
    { spend: 0, impressions: 0, clicks: 0, linkClicks: 0, leads: 0 },
  )
}

/** Coerce the RPC's numeric JSON (numeric columns may arrive as strings). */
export function normalizeReport(raw: unknown): AdsReport {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0)
  const totals = (t: unknown): AdsTotals => {
    const o = (t ?? {}) as Record<string, unknown>
    return {
      spend: num(o.spend),
      impressions: num(o.impressions),
      clicks: num(o.clicks),
      linkClicks: num(o.linkClicks),
      leads: num(o.leads),
    }
  }
  const prev = (r.previous ?? {}) as Record<string, unknown>
  return {
    from: String(r.from ?? ''),
    to: String(r.to ?? ''),
    previousFrom: String(r.previousFrom ?? ''),
    previousTo: String(r.previousTo ?? ''),
    currencies: Array.isArray(r.currencies) ? (r.currencies as string[]) : [],
    attribution: Array.isArray(r.attribution) ? (r.attribution as string[]) : [],
    totals: totals(r.totals),
    previous: { ...totals(prev), days: num(prev.days) },
    series: (Array.isArray(r.series) ? r.series : []).map((p: Record<string, unknown>) => ({
      date: String(p.date),
      spend: num(p.spend),
      impressions: num(p.impressions),
      clicks: num(p.clicks),
      leads: num(p.leads),
    })),
    rows: (Array.isArray(r.rows) ? r.rows : []).map((x: Record<string, unknown>) => ({
      id: String(x.id ?? ''),
      name: (x.name as string | null) ?? null,
      parentName: (x.parentName as string | null) ?? null,
      campaignId: (x.campaignId as string | null) ?? null,
      adsetId: (x.adsetId as string | null) ?? null,
      adAccountId: String(x.adAccountId ?? ''),
      status: typeof x.status === 'string' ? x.status : null,
      ...totals(x),
    })),
    rowsTruncated: Boolean(r.rowsTruncated),
  }
}

/** Human label key for an attribution setting (Ads.attribution.<key>). */
export function attributionKey(setting: string | null | undefined): string {
  switch (setting) {
    case '1d_click':
    case '7d_click':
    case '1d_click_1d_view':
    case '7d_click_1d_view':
    case '1d_click_1d_ev':
    case '7d_click_1d_ev':
    case '7d_click_1d_view_1d_ev':
    case 'skan':
      return setting
    case 'mixed':
      return 'mixed'
    default:
      return setting ? 'other' : 'unknown'
  }
}

/**
 * Join meta_lead_quality() output ({"<id>": {crm, replied, deals}}) onto
 * the report rows. Rows with no CRM leads get zeros.
 */
export function mergeLeadQuality(report: AdsReport, raw: unknown): AdsReport {
  const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Record<string, unknown>>) : {}
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0)
  const totals: LeadQuality = { crm: 0, replied: 0, deals: 0 }
  const rows = report.rows.map((r) => {
    const q = map[r.id]
    const quality = { crm: num(q?.crm), replied: num(q?.replied), deals: num(q?.deals) }
    totals.crm += quality.crm
    totals.replied += quality.replied
    totals.deals += quality.deals
    return { ...r, quality }
  })
  return { ...report, rows, qualityTotals: totals }
}

/** Share of CRM leads that became a deal, or null with none yet. */
export function qualityRate(q: LeadQuality | null | undefined): number | null {
  return q && q.crm > 0 ? q.deals / q.crm : null
}

/** Spend per deal: the real cost of a qualified lead. Null without deals. */
export function costPerDeal(spend: number, q: LeadQuality | null | undefined): number | null {
  return q && q.deals > 0 ? spend / q.deals : null
}
