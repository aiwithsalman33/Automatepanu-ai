import type { DbClient } from '@/lib/db/types'
import type { ObjectStore } from '@/lib/storage/s3'
import { FORM_FILES_BUCKET } from './files'
import { ingestFormResponse, MAX_INGEST_ATTEMPTS } from './ingest-response'
import { deleteResponses } from './responses-api'
import { logText } from './log'
import { parseFormSettings } from './schema'

/** A response younger than this is still in its submit's after(): left alone. */
export const RETRY_AFTER_MS = 2 * 60_000

/**
 * Responses whose CRM step failed (or never ran: a restart between the
 * insert and after()) get another go, oldest first, up to
 * MAX_INGEST_ATTEMPTS each. Spam is never picked up.
 */
export async function retryPendingResponses(db: DbClient, opts: { limit: number; now?: Date }) {
  const now = opts.now ?? new Date()
  const { data, error } = await db
    .from('form_responses')
    .select('id, account_id')
    .is('ingested_at', null)
    .eq('status', 'new')
    .lt('ingest_attempts', MAX_INGEST_ATTEMPTS)
    .lte('submitted_at', new Date(now.getTime() - RETRY_AFTER_MS).toISOString())
    .order('submitted_at', { ascending: true })
    .limit(opts.limit)
  if (error) throw new Error(error.message)
  const out = { checked: 0, done: 0, failed: 0 }
  for (const r of (data ?? []) as { id: string; account_id: string }[]) {
    out.checked++
    const result = await ingestFormResponse(db, r.account_id, r.id, now)
    if (result.status === 'done') out.done++
    else if (result.status === 'failed') out.failed++
  }
  return out
}

// ── Retention ─────────────────────────────────────────────────────────

/** Most responses one tick deletes for retention (all forms together). */
export const RETENTION_PER_TICK = 500
const RETENTION_FORMS_PER_TICK = 200

/**
 * Forms with "delete after N days": their responses submitted more than
 * N days ago are deleted for good (spam too), oldest first, at most
 * `limit` per tick; the next tick carries on. Deleted forms keep their
 * setting. Service role; each delete still filters by account_id.
 * Logs carry form ids and counts only.
 */
export async function applyRetention(db: DbClient, opts: { now?: Date; limit?: number } = {}) {
  const now = opts.now ?? new Date()
  let budget = opts.limit ?? RETENTION_PER_TICK
  const { data, error } = await db
    .from('forms')
    .select('id, account_id, settings')
    .not('settings->retention_days', 'is', null)
    .order('id')
    .limit(RETENTION_FORMS_PER_TICK)
  if (error) throw new Error(error.message)
  const out = { forms: 0, deleted: 0 }
  for (const f of (data ?? []) as { id: string; account_id: string; settings: unknown }[]) {
    if (budget <= 0) break
    const days = parseFormSettings(f.settings).retention_days
    if (!days) continue
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString()
    const { data: old, error: oldError } = await db
      .from('form_responses')
      .select('id')
      .eq('account_id', f.account_id)
      .eq('form_id', f.id)
      .lt('submitted_at', cutoff)
      .order('submitted_at', { ascending: true })
      .limit(budget)
    if (oldError) throw new Error(oldError.message)
    const ids = ((old ?? []) as { id: string }[]).map((r) => r.id)
    if (!ids.length) continue
    const deleted = await deleteResponses(db, f.account_id, f.id, ids)
    budget -= ids.length
    out.forms++
    out.deleted += deleted
    console.log(`[forms] retention: deleted ${deleted} response(s) of form ${f.id} older than ${days} days`)
  }
  return out
}

// ── Stored files of deleted rows ──────────────────────────────────────

/** Files removed from storage per tick. */
export const PURGES_PER_TICK = 200
/** A file storage keeps refusing is given up on (and logged) after this many tries. */
export const MAX_PURGE_ATTEMPTS = 10

/**
 * Remove from storage the uploads whose rows were deleted (queued by a
 * trigger: a response deleted, a contact deleted, retention, a workspace
 * deleted), oldest first. Deleting a missing object is fine, so a retry
 * is harmless. Without storage configured, the queue waits.
 */
export async function purgeDeletedFiles(db: DbClient, store: ObjectStore | null, opts: { limit?: number } = {}) {
  const out = { purged: 0, failed: 0, gaveUp: 0 }
  if (!store) return out
  const { data, error } = await db
    .from('form_file_purges')
    .select('id, storage_path, attempts')
    .order('created_at', { ascending: true })
    .limit(opts.limit ?? PURGES_PER_TICK)
  if (error) throw new Error(error.message)
  for (const p of (data ?? []) as { id: string; storage_path: string; attempts: number }[]) {
    try {
      await store.delete(FORM_FILES_BUCKET, p.storage_path)
      await db.from('form_file_purges').delete().eq('id', p.id)
      out.purged++
    } catch (err) {
      const reason = logText(err)
      if (p.attempts + 1 >= MAX_PURGE_ATTEMPTS) {
        await db.from('form_file_purges').delete().eq('id', p.id)
        out.gaveUp++
        console.error(`[forms] gave up removing stored file (purge ${p.id}) after ${MAX_PURGE_ATTEMPTS} tries: ${reason}`)
      } else {
        await db.from('form_file_purges').update({ attempts: p.attempts + 1 }).eq('id', p.id)
        out.failed++
      }
    }
  }
  return out
}
