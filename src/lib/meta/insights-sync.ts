/**
 * Keeps `meta_insights_daily` fresh. Driven by /api/meta/cron, which the
 * cron container calls every minute; each tick syncs at most a couple of
 * ad accounts that are due:
 *
 *   * never synced          → backfill the last 90 days (async report)
 *   * synced > 2 hours ago  → re-read the last 3 days (Meta keeps
 *                             adjusting recent figures for a while)
 *
 * Service role throughout, and every query is scoped by account_id.
 * A failing ad account is retried after ~15 minutes, not every tick.
 */

import { serviceDb, type DbClient } from '@/lib/db/server'
import { syncCampaigns } from './campaigns'
import { getConnectionToken } from './connection'
import { explainMetaAdsError } from './errors'
import type { GraphUsage } from './graph'
import {
  type AsyncReportOptions,
  type InsightDbRow,
  type InsightsRange,
  fetchInsights,
  THROTTLE_STOP_PCT,
  toDbRow,
} from './insights'

export const RESYNC_AFTER_MS = 2 * 3600_000
export const RETRY_FAILED_AFTER_MS = 15 * 60_000
/** A claim older than this is considered abandoned (crashed tick). */
export const CLAIM_STALE_MS = 15 * 60_000
export const BACKFILL_DAYS = 90
export const RECENT_DAYS = 3
const UPSERT_CHUNK = 500

export interface DueAdAccount {
  id: string
  account_id: string
  ad_account_id: string
  timezone_name: string | null
  insights_backfilled_at: string | null
}

/** YYYY-MM-DD for `date` in an IANA time zone (falls back to UTC). */
export function dateIn(timeZone: string | null | undefined, date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The range one sync of this ad account should cover. */
export function syncRange(acct: Pick<DueAdAccount, 'timezone_name' | 'insights_backfilled_at'>, now = new Date()): {
  range: InsightsRange
  backfill: boolean
} {
  const until = dateIn(acct.timezone_name, now)
  const backfill = !acct.insights_backfilled_at
  return { range: { since: addDays(until, -((backfill ? BACKFILL_DAYS : RECENT_DAYS) - 1)), until }, backfill }
}

/** Selected ad accounts of connected workspaces that are due, oldest first. */
export async function findDueAdAccounts(
  limit: number,
  now = new Date(),
  db: DbClient = serviceDb(),
  accountId?: string,
): Promise<DueAdAccount[]> {
  const staleBefore = new Date(now.getTime() - RESYNC_AFTER_MS).toISOString()
  const claimStale = new Date(now.getTime() - CLAIM_STALE_MS).toISOString()
  let query = db
    .from('meta_ad_accounts')
    .select('id, account_id, ad_account_id, timezone_name, insights_backfilled_at, insights_synced_at, insights_sync_started_at')
    .eq('is_selected', true)
    .or(`insights_synced_at.is.null,insights_synced_at.lt.${staleBefore}`)
    .order('insights_synced_at', { ascending: true, nullsFirst: true })
    .limit(limit * 4)
  if (accountId) query = query.eq('account_id', accountId)
  const { data, error } = await query
  if (error) throw new Error(`meta_ad_accounts due lookup failed: ${error.message}`)
  // Skip rows another tick is working on (claimAdAccount re-checks atomically).
  const rows = ((data ?? []) as (DueAdAccount & { insights_sync_started_at: string | null })[]).filter(
    (r) => !r.insights_sync_started_at || Date.parse(r.insights_sync_started_at) < Date.parse(claimStale),
  )
  if (!rows.length) return []

  const accountIds = [...new Set(rows.map((r) => r.account_id))]
  const { data: conns, error: connErr } = await db
    .from('meta_connections')
    .select('account_id')
    .in('account_id', accountIds)
    .eq('status', 'connected')
  if (connErr) throw new Error(`meta_connections lookup failed: ${connErr.message}`)
  const live = new Set(((conns ?? []) as { account_id: string }[]).map((c) => c.account_id))
  return rows.filter((r) => live.has(r.account_id)).slice(0, limit)
}

/**
 * Take the row for this tick; false if another tick got there first.
 *
 * Counts the updated rows instead of asking for them back: PostgREST 12
 * re-applies an `or` filter to the returned rows, which carry only the
 * selected columns, so `update().or().select()` fails with "column …
 * does not exist".
 */
export async function claimAdAccount(acct: DueAdAccount, now = new Date(), db: DbClient = serviceDb()): Promise<boolean> {
  const claimStale = new Date(now.getTime() - CLAIM_STALE_MS).toISOString()
  const { count, error } = await db
    .from('meta_ad_accounts')
    .update({ insights_sync_started_at: now.toISOString() }, { count: 'exact' })
    .eq('id', acct.id)
    .eq('account_id', acct.account_id)
    .or(`insights_sync_started_at.is.null,insights_sync_started_at.lt.${claimStale}`)
  if (error) throw new Error(`claim failed: ${error.message}`)
  return count === 1
}

export interface SyncOutcome {
  adAccountId: string
  ok: boolean
  rows: number
  backfill: boolean
  usage: GraphUsage
  error?: string
}

/** Replace the cache for `range` with `rows` (scoped by account + ad account). */
export async function storeInsights(args: {
  accountId: string
  adAccountId: string
  range: InsightsRange
  rows: InsightDbRow[]
  /** When the fetch was cut short, don't delete rows we didn't see. */
  complete: boolean
  db?: DbClient
}): Promise<void> {
  const db = args.db ?? serviceDb()
  const now = new Date().toISOString()
  for (let i = 0; i < args.rows.length; i += UPSERT_CHUNK) {
    const chunk = args.rows.slice(i, i + UPSERT_CHUNK).map((r) => ({ ...r, synced_at: now }))
    const { error } = await db
      .from('meta_insights_daily')
      .upsert(chunk, { onConflict: 'account_id,ad_account_id,ad_id,date' })
    if (error) throw new Error(`Could not store insights: ${error.message}`)
  }
  if (!args.complete) return

  // Ads Meta no longer reports for a day in range (e.g. spend corrected
  // to zero) must not linger in the cache.
  const seen = new Set(args.rows.map((r) => `${r.ad_id}|${r.date}`))
  const { data, error } = await db
    .from('meta_insights_daily')
    .select('id, ad_id, date')
    .eq('account_id', args.accountId)
    .eq('ad_account_id', args.adAccountId)
    .gte('date', args.range.since)
    .lte('date', args.range.until)
  if (error) throw new Error(`Could not read cached insights: ${error.message}`)
  const stale = ((data ?? []) as { id: string; ad_id: string; date: string }[])
    .filter((r) => !seen.has(`${r.ad_id}|${r.date}`))
    .map((r) => r.id)
  for (let i = 0; i < stale.length; i += UPSERT_CHUNK) {
    await db
      .from('meta_insights_daily')
      .delete()
      .eq('account_id', args.accountId)
      .in('id', stale.slice(i, i + UPSERT_CHUNK))
  }
}

/** Sync one claimed ad account and record the outcome on its row. */
export async function syncAdAccount(
  acct: DueAdAccount,
  opts: { now?: Date; db?: DbClient; report?: AsyncReportOptions } = {},
): Promise<SyncOutcome> {
  const db = opts.db ?? serviceDb()
  const now = opts.now ?? new Date()
  const { range, backfill } = syncRange(acct, now)
  const base = { adAccountId: acct.ad_account_id, backfill }
  const zero: GraphUsage = { maxUtilPct: 0, regainAccessMinutes: 0 }

  const finish = async (patch: Record<string, unknown>) => {
    await db
      .from('meta_ad_accounts')
      .update({ insights_sync_started_at: null, ...patch })
      .eq('id', acct.id)
      .eq('account_id', acct.account_id)
  }

  try {
    const auth = await getConnectionToken(acct.account_id, db)
    if (!auth) {
      await finish({ insights_sync_error: 'not_connected' })
      return { ...base, ok: false, rows: 0, usage: zero, error: 'not_connected' }
    }
    const fetched = await fetchInsights(
      acct.ad_account_id,
      range,
      { accessToken: auth.accessToken, appSecret: auth.appSecret },
      opts.report,
    )
    const rows = fetched.rows
      .map((r) => toDbRow(acct.account_id, acct.ad_account_id, r))
      .filter((r): r is InsightDbRow => r !== null)
    await storeInsights({
      accountId: acct.account_id,
      adAccountId: acct.ad_account_id,
      range,
      rows,
      complete: !fetched.truncated,
      db,
    })
    // Every campaign, including paused ones with no figures this period.
    await syncCampaigns({
      db,
      accountId: acct.account_id,
      adAccountId: acct.ad_account_id,
      auth: { accessToken: auth.accessToken, appSecret: auth.appSecret },
      now,
    })
    await finish({
      insights_synced_at: now.toISOString(),
      insights_sync_error: null,
      ...(backfill ? { insights_backfilled_at: now.toISOString() } : {}),
    })
    return { ...base, ok: true, rows: rows.length, usage: fetched.usage }
  } catch (err) {
    const why = explainMetaAdsError(err)
    // Retry in ~15 minutes rather than on every tick.
    const retryAt = new Date(now.getTime() - RESYNC_AFTER_MS + RETRY_FAILED_AFTER_MS).toISOString()
    await finish({ insights_synced_at: retryAt, insights_sync_error: why.key }).catch(() => {})
    console.warn('[meta] insights sync failed:', acct.ad_account_id, why.kind, why.detail.slice(0, 200))
    const throttled = why.kind === 'rate_limited' ? { maxUtilPct: 100, regainAccessMinutes: 0 } : zero
    return { ...base, ok: false, rows: 0, usage: throttled, error: why.key }
  }
}

/**
 * One cron tick: sync up to `limit` due ad accounts, stopping early when
 * Meta reports high utilisation (the rest wait for the next tick).
 */
export async function runInsightsSync(
  opts: { limit?: number; now?: Date; db?: DbClient; accountId?: string } = {},
): Promise<SyncOutcome[]> {
  const db = opts.db ?? serviceDb()
  const due = await findDueAdAccounts(opts.limit ?? 2, opts.now, db, opts.accountId)
  const out: SyncOutcome[] = []
  for (const acct of due) {
    if (!(await claimAdAccount(acct, opts.now, db))) continue
    const result = await syncAdAccount(acct, { now: opts.now, db })
    out.push(result)
    if (result.usage.maxUtilPct >= THROTTLE_STOP_PCT) break
  }
  return out
}

/** "Sync now": make the account's selected ad accounts due on the next tick. */
export async function markAccountDue(accountId: string, db: DbClient = serviceDb()): Promise<void> {
  const { error } = await db
    .from('meta_ad_accounts')
    .update({ insights_synced_at: null })
    .eq('account_id', accountId)
    .eq('is_selected', true)
  if (error) throw new Error(`Could not queue a sync: ${error.message}`)
}
