import { serviceDb, type DbClient } from '@/lib/db/server'
import type { LeadgenChange } from './lead-fields'
import { ingestLead } from './lead-ingest'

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
