import type { SharedDb } from '@/lib/db/types'

/**
 * A contact wrote to us on WhatsApp: mark their Meta leads as replied
 * (first reply only) and move any still-New lead to Contacted. Leads a
 * person has already moved on (qualified, won, …) keep their status.
 * Only leads that existed before the message count.
 *
 * Called from the WhatsApp inbound webhook after the message is stored
 * (once per message: replays return before this). Best-effort: never
 * throws, the inbox must not depend on it.
 */
export async function markLeadReplied(db: SharedDb, accountId: string, contactId: string, at: string): Promise<void> {
  try {
    const { error: repliedErr } = await db
      .from('meta_leads')
      .update({ replied_at: at })
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .is('replied_at', null)
      .lte('created_time', at)
    if (repliedErr) console.warn('[meta-leads] replied_at update failed:', repliedErr.message)

    const { error: statusErr } = await db
      .from('meta_leads')
      .update({ status: 'contacted', status_changed_at: at })
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .eq('status', 'new')
      .lte('created_time', at)
    if (statusErr) console.warn('[meta-leads] lead status update failed:', statusErr.message)
  } catch (err) {
    console.warn('[meta-leads] reply hook failed:', err instanceof Error ? err.message : err)
  }
}
