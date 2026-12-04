/**
 * The ad account's campaign list, so the Ads page can show every campaign,
 * not only the ones that ran in the chosen period (insights only cover ads
 * with delivery). Refreshed with each insights sync. Service role; every
 * query is scoped by account_id.
 */

import type { DbClient } from '@/lib/db/server'
import { graphPaginate } from './graph'

export const CAMPAIGN_FIELDS = ['id', 'name', 'status', 'effective_status', 'objective', 'created_time'] as const

export interface MetaCampaign {
  id: string
  name?: string
  status?: string
  effective_status?: string
  objective?: string
  created_time?: string
}

export async function fetchCampaigns(
  adAccountId: string,
  auth: { accessToken: string; appSecret?: string | null },
): Promise<{ items: MetaCampaign[]; truncated: boolean }> {
  return graphPaginate<MetaCampaign>(`/${adAccountId}/campaigns`, {
    accessToken: auth.accessToken,
    ...(auth.appSecret ? { appSecretProof: auth.appSecret } : {}),
    query: { fields: CAMPAIGN_FIELDS, limit: 200 },
    maxPages: 10,
    errorMessage: 'Failed to list campaigns',
  })
}

const NUMERIC_ID = /^[0-9]+$/

function isoOrNull(v: string | undefined): string | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Upsert the campaigns Meta returned for one ad account. When the list is
 * complete, campaigns Meta no longer returns (deleted) are removed.
 */
export async function storeCampaigns(args: {
  db: DbClient
  accountId: string
  adAccountId: string
  campaigns: MetaCampaign[]
  complete: boolean
  now: Date
}): Promise<number> {
  const { db, accountId, adAccountId, now } = args
  const syncedAt = now.toISOString()
  const rows = args.campaigns
    .filter((c) => typeof c.id === 'string' && NUMERIC_ID.test(c.id))
    .map((c) => ({
      account_id: accountId,
      ad_account_id: adAccountId,
      campaign_id: c.id,
      name: c.name ?? null,
      status: c.status ?? null,
      effective_status: c.effective_status ?? null,
      objective: c.objective ?? null,
      created_time: isoOrNull(c.created_time),
      synced_at: syncedAt,
    }))
  if (rows.length) {
    const { error } = await db.from('meta_campaigns').upsert(rows, { onConflict: 'account_id,campaign_id' })
    if (error) throw new Error(`meta_campaigns upsert failed: ${error.message}`)
  }
  if (args.complete) {
    const { error } = await db
      .from('meta_campaigns')
      .delete()
      .eq('account_id', accountId)
      .eq('ad_account_id', adAccountId)
      .lt('synced_at', syncedAt)
    if (error) throw new Error(`meta_campaigns prune failed: ${error.message}`)
  }
  return rows.length
}

/** Best effort: a failure here must not fail the insights sync. */
export async function syncCampaigns(args: {
  db: DbClient
  accountId: string
  adAccountId: string
  auth: { accessToken: string; appSecret?: string | null }
  now: Date
}): Promise<number | null> {
  try {
    const { items, truncated } = await fetchCampaigns(args.adAccountId, args.auth)
    return await storeCampaigns({
      db: args.db,
      accountId: args.accountId,
      adAccountId: args.adAccountId,
      campaigns: items,
      complete: !truncated,
      now: args.now,
    })
  } catch (err) {
    console.warn('[meta] campaign list sync failed:', args.adAccountId, err instanceof Error ? err.message.slice(0, 200) : err)
    return null
  }
}
