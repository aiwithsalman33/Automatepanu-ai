/**
 * Meta Marketing API insights: fetch ad-level daily figures for an ad
 * account and turn them into rows for `meta_insights_daily`.
 *
 * We only ever ask for `level=ad` with `time_increment=1`. Campaign, ad
 * set and account totals are sums of ad rows (spend, impressions, clicks
 * and leads are additive), so one request family covers every level of
 * the Ads page.
 *
 * Attribution: `use_unified_attribution_setting=true` makes `actions`
 * follow each ad set's own attribution setting, the same numbers Ads
 * Manager shows. We never ask for the removed 7d_view / 28d_view
 * windows; the setting in force comes back as `attribution_setting` and
 * the page shows it as a label.
 *
 * Short ranges are read synchronously. Long ones (backfill) run as an
 * async report job (POST …/insights → report_run_id → poll → read), as
 * Meta recommends for big ad-level pulls.
 *
 * https://developers.facebook.com/docs/marketing-api/insights/best-practices
 */

import { type GraphUsage, graphFetchResult, MetaApiError } from './graph'

export interface MetaAction {
  action_type: string
  value: string | number
}

export interface MetaInsightRow {
  account_id?: string
  campaign_id?: string
  campaign_name?: string
  adset_id?: string
  adset_name?: string
  ad_id?: string
  ad_name?: string
  account_currency?: string
  spend?: string
  impressions?: string
  clicks?: string
  inline_link_clicks?: string
  actions?: MetaAction[]
  attribution_setting?: string
  date_start?: string
  date_stop?: string
}

export interface InsightDbRow {
  account_id: string
  ad_account_id: string
  date: string
  campaign_id: string | null
  campaign_name: string | null
  adset_id: string | null
  adset_name: string | null
  ad_id: string
  ad_name: string | null
  currency: string | null
  spend: number
  impressions: number
  clicks: number
  link_clicks: number
  leads: number
  actions: MetaAction[]
  attribution_setting: string | null
}

export const INSIGHT_FIELDS = [
  'account_id',
  'account_currency',
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'spend',
  'impressions',
  'clicks',
  'inline_link_clicks',
  'actions',
  'attribution_setting',
].join(',')

/** Above this utilisation (%) we stop starting new work and let the next tick continue. */
export const THROTTLE_STOP_PCT = 75

/** Ranges longer than this (days) use an async report job. */
export const ASYNC_RANGE_DAYS = 7

const LEAD_TOTAL = 'lead'
const LEAD_PARTS = ['onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'] as const
const LEAD_LEGACY = 'leadgen_grouped'

function n(v: unknown): number {
  const x = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(x) ? x : 0
}

/**
 * Leads from Meta's `actions`. `lead` is Meta's own total (instant-form
 * leads + website pixel leads); when it's absent we add the two parts.
 * Never sum `lead` with its parts: that double-counts.
 */
export function leadsFromActions(actions: readonly MetaAction[] | undefined): number {
  if (!actions?.length) return 0
  const byType = new Map<string, number>()
  for (const a of actions) byType.set(a.action_type, (byType.get(a.action_type) ?? 0) + n(a.value))
  if (byType.has(LEAD_TOTAL)) return Math.round(byType.get(LEAD_TOTAL)!)
  if (LEAD_PARTS.some((t) => byType.has(t))) {
    return Math.round(LEAD_PARTS.reduce((sum, t) => sum + (byType.get(t) ?? 0), 0))
  }
  return Math.round(byType.get(LEAD_LEGACY) ?? 0)
}

/** Keep only the lead-related actions; the rest isn't used and bloats the row. */
function leadActions(actions: readonly MetaAction[] | undefined): MetaAction[] {
  return (actions ?? []).filter((a) => /lead/i.test(a.action_type))
}

export function toDbRow(accountId: string, adAccountId: string, r: MetaInsightRow): InsightDbRow | null {
  if (!r.ad_id || !r.date_start) return null
  return {
    account_id: accountId,
    ad_account_id: adAccountId,
    date: r.date_start,
    campaign_id: r.campaign_id ?? null,
    campaign_name: r.campaign_name ?? null,
    adset_id: r.adset_id ?? null,
    adset_name: r.adset_name ?? null,
    ad_id: r.ad_id,
    ad_name: r.ad_name ?? null,
    currency: r.account_currency ?? null,
    spend: Math.round(n(r.spend) * 100) / 100,
    impressions: Math.round(n(r.impressions)),
    clicks: Math.round(n(r.clicks)),
    link_clicks: Math.round(n(r.inline_link_clicks)),
    leads: leadsFromActions(r.actions),
    actions: leadActions(r.actions),
    attribution_setting: r.attribution_setting ?? null,
  }
}

export interface InsightsRange {
  /** YYYY-MM-DD, inclusive, ad account time zone. */
  since: string
  until: string
}

export function rangeDays(range: InsightsRange): number {
  const ms = Date.parse(`${range.until}T00:00:00Z`) - Date.parse(`${range.since}T00:00:00Z`)
  return Math.round(ms / 86_400_000) + 1
}

function insightsQuery(range: InsightsRange) {
  return {
    level: 'ad',
    time_increment: 1,
    time_range: JSON.stringify({ since: range.since, until: range.until }),
    fields: INSIGHT_FIELDS,
    use_unified_attribution_setting: 'true',
    limit: 500,
  }
}

export interface FetchInsightsResult {
  rows: MetaInsightRow[]
  /** Highest utilisation seen across the calls. */
  usage: GraphUsage
  truncated: boolean
}

interface Page {
  data?: MetaInsightRow[]
  paging?: { next?: string }
}

function maxUsage(a: GraphUsage, b: GraphUsage): GraphUsage {
  return {
    maxUtilPct: Math.max(a.maxUtilPct, b.maxUtilPct),
    regainAccessMinutes: Math.max(a.regainAccessMinutes, b.regainAccessMinutes),
  }
}

interface Auth {
  accessToken: string
  appSecret?: string | null
}

async function readPages(
  first: string,
  query: Record<string, string | number> | undefined,
  auth: Auth,
  maxPages: number,
): Promise<FetchInsightsResult> {
  const rows: MetaInsightRow[] = []
  let usage: GraphUsage = { maxUtilPct: 0, regainAccessMinutes: 0 }
  let next: string | undefined = first
  let q = query
  let pages = 0
  while (next && pages < maxPages) {
    const res: { data: Page; usage: GraphUsage } = await graphFetchResult<Page>(next, {
      accessToken: auth.accessToken,
      ...(auth.appSecret ? { appSecretProof: auth.appSecret } : {}),
      query: q,
      errorMessage: 'Meta insights request failed',
    })
    q = undefined
    pages++
    usage = maxUsage(usage, res.usage)
    rows.push(...(res.data.data ?? []))
    next = res.data.paging?.next
    // Don't keep paging into a throttle; what we have is still useful.
    if (usage.maxUtilPct >= 95) break
  }
  return { rows, usage, truncated: Boolean(next) }
}

/** Synchronous read: fine for a few days of one ad account. */
export async function fetchInsightsSync(
  adAccountId: string,
  range: InsightsRange,
  auth: Auth,
  maxPages = 40,
): Promise<FetchInsightsResult> {
  return readPages(`${adAccountId}/insights`, insightsQuery(range), auth, maxPages)
}

export interface AsyncReportOptions {
  /** Max time to wait for Meta to finish the job (ms). */
  timeoutMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  maxPages?: number
}

interface ReportStatus {
  id?: string
  async_status?: string
  async_percent_completion?: number
}

/** Async report job: start, poll until done, then read its pages. */
export async function fetchInsightsAsync(
  adAccountId: string,
  range: InsightsRange,
  auth: Auth,
  opts: AsyncReportOptions = {},
): Promise<FetchInsightsResult> {
  const { timeoutMs = 120_000, pollMs = 3_000, maxPages = 200 } = opts
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const start = await graphFetchResult<{ report_run_id?: string }>(`${adAccountId}/insights`, {
    method: 'POST',
    accessToken: auth.accessToken,
    ...(auth.appSecret ? { appSecretProof: auth.appSecret } : {}),
    query: insightsQuery(range),
    errorMessage: 'Meta insights report could not start',
  })
  const runId = start.data.report_run_id
  if (!runId || !/^\d+$/.test(runId)) throw new Error('Meta did not return a report run id.')
  let usage = start.usage

  const deadline = Date.now() + timeoutMs
  for (;;) {
    const status = await graphFetchResult<ReportStatus>(runId, {
      accessToken: auth.accessToken,
      ...(auth.appSecret ? { appSecretProof: auth.appSecret } : {}),
      query: { fields: 'async_status,async_percent_completion' },
    })
    usage = maxUsage(usage, status.usage)
    const s = status.data.async_status
    if (s === 'Job Completed') break
    if (s === 'Job Failed' || s === 'Job Skipped') {
      throw new MetaApiError(`Meta insights report ${s.toLowerCase()}`, { httpStatus: 502, code: 2 })
    }
    if (Date.now() >= deadline) throw new Error('Meta insights report timed out.')
    await sleep(pollMs)
  }

  const read = await readPages(`${runId}/insights`, { limit: 500 }, auth, maxPages)
  return { ...read, usage: maxUsage(usage, read.usage) }
}

/** Picks the sync or async path by range length. */
export async function fetchInsights(
  adAccountId: string,
  range: InsightsRange,
  auth: Auth,
  opts: AsyncReportOptions = {},
): Promise<FetchInsightsResult> {
  return rangeDays(range) > ASYNC_RANGE_DAYS
    ? fetchInsightsAsync(adAccountId, range, auth, opts)
    : fetchInsightsSync(adAccountId, range, auth)
}
