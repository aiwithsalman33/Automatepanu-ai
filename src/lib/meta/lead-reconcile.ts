/**
 * Safety net for missed leadgen webhooks, driven by /api/meta/cron.
 *
 * Every ~15 minutes each selected Page is "reconciled": its forms are
 * listed (refreshing names and questions), each form's leads since the
 * last run (minus an overlap) are read, and any lead we don't have yet
 * goes through the same ingestLead() as the webhook. Events that failed
 * earlier (Meta down, token hiccup) are retried a few times.
 *
 * "Backfill last 90 days" sets leads_backfill_requested_at on the
 * workspace's Pages; the next run reads 90 days instead of the window.
 *
 * Service role throughout; every query is scoped by account_id.
 */

import { serviceDb, type DbClient } from '@/lib/db/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getAccountAppSecret } from './connection'
import { explainMetaAdsError } from './errors'
import { ingestLead, MAX_ATTEMPTS, upsertForm } from './lead-ingest'
import { listFormLeads, listPageForms } from './leads-graph'

/** How often each selected Page is asked for new leads (the cron ticks every minute). */
export const RECONCILE_EVERY_MS = 60_000
export const RECONCILE_OVERLAP_MS = 60 * 60_000
export const FIRST_RUN_LOOKBACK_MS = 24 * 3600_000
export const BACKFILL_DAYS = 90
export const CLAIM_STALE_MS = 15 * 60_000
/** Failed events are retried only after this long. */
export const RETRY_AFTER_MS = 5 * 60_000

export interface DuePage {
  id: string
  account_id: string
  page_id: string
  leads_synced_at: string | null
  leads_sync_started_at: string | null
  leads_backfill_requested_at: string | null
}

export interface ReconcileResult {
  accountId: string
  pageId: string
  ok: boolean
  checked: number
  created: number
  error?: string
}

/** Selected Pages of connected workspaces that are due (or asked for a backfill). */
export async function findDuePages(
  limit: number,
  now: Date,
  db: DbClient = serviceDb(),
  accountId?: string,
): Promise<DuePage[]> {
  const dueBefore = new Date(now.getTime() - RECONCILE_EVERY_MS).toISOString()
  let q = db
    .from('meta_pages')
    .select('id, account_id, page_id, leads_synced_at, leads_sync_started_at, leads_backfill_requested_at')
    .eq('is_selected', true)
    .or(`leads_synced_at.is.null,leads_synced_at.lt.${dueBefore},leads_backfill_requested_at.not.is.null`)
    .order('leads_synced_at', { ascending: true, nullsFirst: true })
    .limit(limit * 5)
  if (accountId) q = q.eq('account_id', accountId)
  const { data, error } = await q
  if (error || !data) return []
  const staleBefore = now.getTime() - CLAIM_STALE_MS
  const pages = (data as DuePage[]).filter(
    (p) => !p.leads_sync_started_at || Date.parse(p.leads_sync_started_at) < staleBefore,
  )
  if (pages.length === 0) return []

  const accounts = [...new Set(pages.map((p) => p.account_id))]
  const { data: conns } = await db
    .from('meta_connections')
    .select('account_id')
    .in('account_id', accounts)
    .eq('status', 'connected')
  const connected = new Set(((conns as { account_id: string }[] | null) ?? []).map((c) => c.account_id))
  return pages.filter((p) => connected.has(p.account_id)).slice(0, limit)
}

/**
 * Atomically mark a Page as being reconciled; false if someone else got it.
 * Counts the updated rows rather than returning them: PostgREST 12 rejects
 * `update().or().select()` with "column … does not exist".
 */
export async function claimPage(page: DuePage, now: Date, db: DbClient = serviceDb()): Promise<boolean> {
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS).toISOString()
  const { count, error } = await db
    .from('meta_pages')
    .update({ leads_sync_started_at: now.toISOString() }, { count: 'exact' })
    .eq('id', page.id)
    .eq('account_id', page.account_id)
    .or(`leads_sync_started_at.is.null,leads_sync_started_at.lt.${staleBefore}`)
  if (error) console.warn(`[meta-leads] claim page ${page.page_id} failed: ${error.message}`)
  return (count ?? 0) > 0
}

/** Where this run starts reading, in unix seconds. */
export function reconcileSince(page: Pick<DuePage, 'leads_synced_at' | 'leads_backfill_requested_at'>, now: Date): {
  sinceUnix: number
  backfill: boolean
} {
  if (page.leads_backfill_requested_at) {
    return { sinceUnix: Math.floor((now.getTime() - BACKFILL_DAYS * 86400_000) / 1000), backfill: true }
  }
  const from = page.leads_synced_at
    ? Date.parse(page.leads_synced_at) - RECONCILE_OVERLAP_MS
    : now.getTime() - FIRST_RUN_LOOKBACK_MS
  return { sinceUnix: Math.floor(from / 1000), backfill: false }
}

export async function reconcilePage(
  page: DuePage,
  opts: { now?: Date; db?: DbClient } = {},
): Promise<ReconcileResult> {
  const now = opts.now ?? new Date()
  const db = opts.db ?? serviceDb()
  const base = { accountId: page.account_id, pageId: page.page_id }
  const { sinceUnix, backfill } = reconcileSince(page, now)
  let checked = 0
  let created = 0
  try {
    const { data: row } = await db
      .from('meta_pages')
      .select('page_access_token')
      .eq('id', page.id)
      .eq('account_id', page.account_id)
      .maybeSingle<{ page_access_token: string | null }>()
    if (!row?.page_access_token) throw Object.assign(new Error('page token missing'), { key: 'token_invalid' })
    const token = decrypt(row.page_access_token)
    const appSecret = await getAccountAppSecret(page.account_id, db)

    const forms = await listPageForms(page.page_id, token, appSecret)
    for (const form of forms) {
      await upsertForm(db, page.account_id, page.page_id, form)
      const { items } = await listFormLeads(form.id, token, sinceUnix, backfill ? 50 : 5, appSecret)
      if (items.length === 0) continue
      checked += items.length

      const ids = items.map((l) => l.id)
      const { data: known } = await db
        .from('meta_leads')
        .select('leadgen_id')
        .eq('account_id', page.account_id)
        .in('leadgen_id', ids)
      const have = new Set(((known as { leadgen_id: string }[] | null) ?? []).map((k) => k.leadgen_id))
      for (const lead of items) {
        if (have.has(lead.id) || !/^[0-9]+$/.test(lead.id)) continue
        const res = await ingestLead({
          accountId: page.account_id,
          pageId: page.page_id,
          leadgenId: lead.id,
          formId: form.id,
          source: backfill ? 'backfill' : 'reconcile',
          lead,
          db,
          now,
        })
        if (res.status === 'created') created++
      }
    }

    await db
      .from('meta_pages')
      .update({
        leads_synced_at: now.toISOString(),
        leads_sync_started_at: null,
        leads_sync_error: null,
        ...(backfill ? { leads_backfill_requested_at: null, leads_backfilled_at: now.toISOString() } : {}),
      })
      .eq('id', page.id)
      .eq('account_id', page.account_id)
    return { ...base, ok: true, checked, created }
  } catch (err) {
    const explained = explainMetaAdsError(err)
    const key = (err as { key?: string }).key ?? explained.key
    // Meta's own words (never the token) so an unmapped error is diagnosable.
    const detail = explained.detail.replace(/(access_token|appsecret_proof)=[^&\s]+/gi, '$1=…').slice(0, 300)
    console.error(
      `[meta-leads] reconcile page ${page.page_id} (account ${page.account_id}) failed: ${key}` +
        ` (code ${explained.code ?? '-'}/${explained.subcode ?? '-'}): ${detail}`,
    )
    // Due again in RECONCILE_EVERY_MS; the backfill request stays set.
    await db
      .from('meta_pages')
      .update({ leads_synced_at: now.toISOString(), leads_sync_started_at: null, leads_sync_error: key })
      .eq('id', page.id)
      .eq('account_id', page.account_id)
    return { ...base, ok: false, checked, created, error: key }
  }
}

/** Retry webhook events that failed (or never finished) a few minutes ago. */
export async function retryFailedEvents(
  opts: { now?: Date; db?: DbClient; limit?: number; accountId?: string } = {},
): Promise<number> {
  const now = opts.now ?? new Date()
  const db = opts.db ?? serviceDb()
  const before = new Date(now.getTime() - RETRY_AFTER_MS).toISOString()
  let q = db
    .from('meta_lead_events')
    .select('account_id, leadgen_id, page_id, form_id, source, attempts')
    .neq('status', 'processed')
    .lt('attempts', MAX_ATTEMPTS)
    .lt('received_at', before)
    .order('received_at', { ascending: true })
    .limit(opts.limit ?? 20)
  if (opts.accountId) q = q.eq('account_id', opts.accountId)
  const { data } = await q
  let created = 0
  for (const ev of (data as {
    account_id: string
    leadgen_id: string
    page_id: string | null
    form_id: string | null
    source: 'webhook' | 'reconcile' | 'backfill'
  }[] | null) ?? []) {
    if (!ev.page_id) continue
    const res = await ingestLead({
      accountId: ev.account_id,
      pageId: ev.page_id,
      leadgenId: ev.leadgen_id,
      formId: ev.form_id,
      source: ev.source,
      db,
      now,
    })
    if (res.status === 'created') created++
  }
  return created
}

export async function runLeadsReconcile(
  opts: { limit?: number; now?: Date; db?: DbClient; accountId?: string } = {},
): Promise<ReconcileResult[]> {
  const now = opts.now ?? new Date()
  const db = opts.db ?? serviceDb()
  const results: ReconcileResult[] = []
  await retryFailedEvents({ now, db, accountId: opts.accountId })
  const due = await findDuePages(opts.limit ?? 5, now, db, opts.accountId)
  for (const page of due) {
    if (!(await claimPage(page, now, db))) continue
    const res = await reconcilePage(page, { now, db })
    results.push(res)
    // Meta says slow down: leave the rest for the next tick.
    if (res.error === 'rate_limited') break
  }
  return results
}

/** "Backfill last 90 days": every selected Page of the workspace, next tick. */
export async function requestBackfill(accountId: string, now: Date = new Date(), db: DbClient = serviceDb()) {
  const { data } = await db
    .from('meta_pages')
    .update({ leads_backfill_requested_at: now.toISOString(), leads_synced_at: null })
    .eq('account_id', accountId)
    .eq('is_selected', true)
    .select('id')
  return Array.isArray(data) ? data.length : 0
}
