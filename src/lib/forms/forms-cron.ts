import type { DbClient } from '@/lib/db/types'
import { ingestFormResponse, MAX_INGEST_ATTEMPTS } from './ingest-response'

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
