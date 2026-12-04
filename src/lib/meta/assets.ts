/**
 * Discover and manage the Meta assets a connection can use: business
 * portfolios, ad accounts and Facebook Pages, plus the Page leadgen
 * webhook subscription.
 *
 * Every call here uses a token this app issued, so appsecret_proof is on.
 * Page subscription calls use the *Page* access token, as Meta requires.
 */

import { MetaApiError, graphFetch, graphPaginate } from './graph'
import { tokenAuth } from './token'

export interface MetaBusiness {
  id: string
  name?: string
}

export interface MetaAdAccount {
  /** "act_<digits>" */
  id: string
  account_id?: string
  name?: string
  currency?: string
  timezone_name?: string
  /** 1 active, 2 disabled, 3 unsettled, 7 pending risk review, 9 in grace period, 100/101 closed */
  account_status?: number
  business?: { id: string; name?: string }
}

export interface MetaPage {
  id: string
  name?: string
  /** Page access token — server only; never return it to a browser. */
  access_token?: string
  tasks?: string[]
}

const AD_ACCOUNT_FIELDS = 'id,account_id,name,currency,timezone_name,account_status,business{id,name}'

function opts(accessToken: string, appSecret?: string | null) {
  return tokenAuth(accessToken, appSecret)
}

export async function listBusinesses(accessToken: string, appSecret?: string | null): Promise<MetaBusiness[]> {
  const { items } = await graphPaginate<MetaBusiness>('me/businesses', {
    ...opts(accessToken, appSecret),
    query: { fields: 'id,name', limit: 100 },
    maxPages: 5,
  })
  return items
}

export async function getBusiness(businessId: string, accessToken: string, appSecret?: string | null): Promise<MetaBusiness> {
  return graphFetch<MetaBusiness>(businessId, { ...opts(accessToken, appSecret), query: { fields: 'id,name' } })
}

/**
 * Every ad account the token can report on: the business's owned and
 * client ad accounts, plus /me/adaccounts (what a system user or user was
 * granted directly). Edges the token lacks permission for are skipped —
 * a client business often can't list `client_ad_accounts`.
 */
export async function listAdAccounts(args: {
  accessToken: string
  appSecret?: string | null
  businessIds?: string[]
}): Promise<MetaAdAccount[]> {
  const sources: string[] = ['me/adaccounts']
  for (const b of args.businessIds ?? []) sources.push(`${b}/owned_ad_accounts`, `${b}/client_ad_accounts`)
  const byId = new Map<string, MetaAdAccount>()
  let firstError: unknown = null
  let anyOk = false
  for (const source of sources) {
    try {
      const { items } = await graphPaginate<MetaAdAccount>(source, {
        ...opts(args.accessToken, args.appSecret),
        query: { fields: AD_ACCOUNT_FIELDS, limit: 100 },
        maxPages: 10,
      })
      anyOk = true
      for (const a of items) if (/^act_\d+$/.test(a.id) && !byId.has(a.id)) byId.set(a.id, a)
    } catch (err) {
      firstError ??= err
    }
  }
  if (!anyOk && firstError) throw firstError
  return [...byId.values()].sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
}

/** Pages the token can manage, each with its Page access token and tasks. */
export async function listPages(accessToken: string, appSecret?: string | null): Promise<MetaPage[]> {
  const { items } = await graphPaginate<MetaPage>('me/accounts', {
    ...opts(accessToken, appSecret),
    query: { fields: 'id,name,access_token,tasks', limit: 100 },
    maxPages: 10,
  })
  return items.filter((p) => /^\d+$/.test(p.id))
}

/** Lead Ads need the ADVERTISE task (or MANAGE, which includes it) on the Page. */
export function pageCanReadLeads(tasks: readonly string[] | undefined): boolean {
  if (!tasks || tasks.length === 0) return true // Meta omits tasks for some token types; let Meta decide
  return tasks.includes('ADVERTISE') || tasks.includes('MANAGE')
}

/** POST /{page_id}/subscribed_apps?subscribed_fields=leadgen — idempotent. */
export async function subscribePageToLeadgen(args: {
  pageId: string
  pageAccessToken: string
  appSecret?: string | null
}): Promise<void> {
  const data = await graphFetch<{ success?: boolean }>(`${args.pageId}/subscribed_apps`, {
    method: 'POST',
    accessToken: args.pageAccessToken,
    ...(args.appSecret ? { appSecretProof: args.appSecret } : {}),
    query: { subscribed_fields: 'leadgen' },
    retryServerErrors: true,
  })
  if (data.success === false) throw new Error('Meta did not confirm the Page subscription.')
}

/** DELETE /{page_id}/subscribed_apps — a Page that's already gone counts as done. */
export async function unsubscribePage(args: {
  pageId: string
  pageAccessToken: string
  appSecret?: string | null
}): Promise<void> {
  try {
    await graphFetch(`${args.pageId}/subscribed_apps`, {
      method: 'DELETE',
      accessToken: args.pageAccessToken,
      ...(args.appSecret ? { appSecretProof: args.appSecret } : {}),
    })
  } catch (err) {
    if (err instanceof MetaApiError && (err.httpStatus === 404 || err.isAuthError)) return
    throw err
  }
}

/**
 * Is THIS app subscribed to the Page's leadgen field? Returns null when
 * Meta won't say (permission errors) so callers don't report a false "no".
 */
export async function pageLeadgenSubscribed(args: {
  pageId: string
  pageAccessToken: string
  appId: string
  appSecret?: string | null
}): Promise<boolean | null> {
  try {
    const data = await graphFetch<{ data?: { id?: string; subscribed_fields?: string[] }[] }>(
      `${args.pageId}/subscribed_apps`,
      { accessToken: args.pageAccessToken, ...(args.appSecret ? { appSecretProof: args.appSecret } : {}) },
    )
    const ours = (data.data ?? []).find((a) => a.id === args.appId)
    return Boolean(ours?.subscribed_fields?.includes('leadgen'))
  } catch {
    return null
  }
}
