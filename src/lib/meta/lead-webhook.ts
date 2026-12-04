import { serviceDb, type DbClient } from '@/lib/db/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import { signatureMatchesSecret, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import type { LeadgenChange } from './lead-fields'
import { ingestLead } from './lead-ingest'

/**
 * Leadgen webhooks come from each workspace's OWN Meta app, so there is no
 * server-wide secret: every workspace that saved its app secret gets a
 * verify token, and its webhooks are signed with its secret.
 */

/** GET verification: is this the verify token of some live connection? */
export async function leadgenVerifyTokenKnown(presented: string, db: DbClient = serviceDb()): Promise<boolean> {
  if (!/^[a-f0-9]{48}$/.test(presented)) return false
  const { data, error } = await db
    .from('meta_connections')
    .select('webhook_verify_token')
    .eq('webhook_verify_token', presented)
    .neq('status', 'disconnected')
    .limit(1)
    .maybeSingle()
  if (error || !data) return false
  return verifyTokenMatches((data as { webhook_verify_token: string }).webhook_verify_token, presented)
}

/**
 * Keep only the changes signed by the app secret of the workspace that
 * owns their Page. A change for an unknown Page, or one whose owner has no
 * secret (or whose signature doesn't match it), is dropped.
 */
export async function authorizeLeadgenChanges(
  rawBody: string,
  signature: string | null,
  changes: LeadgenChange[],
  db: DbClient = serviceDb(),
): Promise<LeadgenChange[]> {
  if (!signature || changes.length === 0) return []
  const pageIds = [...new Set(changes.map((c) => c.pageId))]
  const { data: pages, error } = await db
    .from('meta_pages')
    .select('account_id, page_id')
    .in('page_id', pageIds)
    .eq('is_selected', true)
  if (error) throw new Error(error.message)
  const owner = new Map(((pages as { account_id: string; page_id: string }[] | null) ?? []).map((p) => [p.page_id, p.account_id]))
  const accountIds = [...new Set(owner.values())]
  if (accountIds.length === 0) return []

  const { data: conns, error: connErr } = await db
    .from('meta_connections')
    .select('account_id, app_secret')
    .in('account_id', accountIds)
    .neq('status', 'disconnected')
  if (connErr) throw new Error(connErr.message)
  const signedBy = new Set<string>()
  for (const c of (conns as { account_id: string; app_secret: string | null }[] | null) ?? []) {
    if (!c.app_secret) continue
    let secret: string
    try {
      secret = decrypt(c.app_secret)
    } catch {
      continue
    }
    if (signatureMatchesSecret(rawBody, signature, secret)) signedBy.add(c.account_id)
  }
  return changes.filter((c) => {
    const accountId = owner.get(c.pageId)
    return accountId !== undefined && signedBy.has(accountId)
  })
}

/**
 * page_id → workspace through the one *selected* meta_pages row (a unique
 * index guarantees at most one). Leads for Pages nobody selected are
 * dropped: there's no workspace to store them in.
 */
export async function processLeadgenChanges(changes: LeadgenChange[], db: DbClient = serviceDb()) {
  const pageIds = [...new Set(changes.map((c) => c.pageId))]
  const { data, error } = await db
    .from('meta_pages')
    .select('account_id, page_id')
    .in('page_id', pageIds)
    .eq('is_selected', true)
  if (error) throw new Error(error.message)
  const owner = new Map(((data as { account_id: string; page_id: string }[] | null) ?? []).map((p) => [p.page_id, p.account_id]))

  for (const c of changes) {
    const accountId = owner.get(c.pageId)
    if (!accountId) {
      console.warn(`[meta-leads] lead ${c.leadgenId} for unselected page ${c.pageId}; ignored`)
      continue
    }
    await ingestLead({
      accountId,
      pageId: c.pageId,
      leadgenId: c.leadgenId,
      formId: c.formId,
      source: 'webhook',
      payload: {
        page_id: c.pageId,
        form_id: c.formId,
        leadgen_id: c.leadgenId,
        ad_id: c.adId,
        adgroup_id: c.adgroupId,
        created_time: c.createdTime,
      },
      db,
    })
  }
}
