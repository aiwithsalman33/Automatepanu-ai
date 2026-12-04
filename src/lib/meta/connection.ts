/**
 * Server-side state of an account's Meta Ads & Leads connection.
 *
 * Runs with the service role (tokens are not granted to wacrm_app), so
 * EVERY query here filters by account_id. Callers (route handlers) must
 * have checked the caller's role first: admin+ for writes.
 */

import { serviceDb, type DbClient } from '@/lib/db/server'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import type { MetaAdAccount, MetaBusiness, MetaPage } from './assets'
import {
  getBusiness,
  listAdAccounts,
  listBusinesses,
  listPages,
  pageCanReadLeads,
  pageLeadgenSubscribed,
  subscribePageToLeadgen,
  unsubscribePage,
} from './assets'
import { META_SCOPES_FOR, missingScopes } from './config'
import { explainMetaAdsError } from './errors'
import { MetaApiError } from './graph'
import { debugToken, getGrantedScopes, getMe, inspectToken, type MetaMe } from './token'

export type ConnectionStatus = 'pending' | 'connected' | 'error' | 'disconnected'

export interface ConnectionRow {
  id: string
  account_id: string
  meta_user_id: string | null
  meta_user_name: string | null
  business_id: string | null
  business_name: string | null
  client_business_id: string | null
  token_type: 'system_user' | 'user'
  access_token: string
  token_expires_at: string | null
  scopes: string[]
  status: ConnectionStatus
  connected_at: string | null
  last_checked_at: string | null
  last_error: string | null
  /** The Meta app that issued the token (GET /app). */
  app_id: string | null
  /** encrypt()ed app secret, or null when the account didn't give one. */
  app_secret: string | null
  webhook_verify_token: string | null
}

export interface AdAccountRow {
  id: string
  ad_account_id: string
  name: string | null
  currency: string | null
  timezone_name: string | null
  account_status: number | null
  business_id: string | null
  is_selected: boolean
}

export interface PageRow {
  id: string
  page_id: string
  name: string | null
  page_access_token: string | null
  tasks: string[]
  is_selected: boolean
  leadgen_subscribed_at: string | null
  last_error: string | null
}

/** What the browser may see: no tokens. */
export interface ConnectionView {
  status: ConnectionStatus | 'not_connected'
  businessId: string | null
  businessName: string | null
  metaUserName: string | null
  tokenType: 'system_user' | 'user' | null
  tokenExpiresAt: string | null
  scopes: string[]
  missingScopes: { ads: string[]; leads: string[] }
  connectedAt: string | null
  lastCheckedAt: string | null
  lastError: string | null
  appId: string | null
  /** True when an app secret is saved (instant lead webhooks possible). */
  hasAppSecret: boolean
  /** Verify token for the Page leadgen webhook. Routes strip it for non-admins. */
  webhookVerifyToken: string | null
  adAccounts: Omit<AdAccountRow, never>[]
  pages: (Omit<PageRow, 'page_access_token'> & { canReadLeads: boolean })[]
}

const CONNECTION_COLUMNS =
  'id, account_id, meta_user_id, meta_user_name, business_id, business_name, client_business_id, token_type, access_token, token_expires_at, scopes, status, connected_at, last_checked_at, last_error, app_id, app_secret, webhook_verify_token'
const AD_ACCOUNT_COLUMNS =
  'id, ad_account_id, name, currency, timezone_name, account_status, business_id, is_selected'
const PAGE_COLUMNS =
  'id, page_id, name, page_access_token, tasks, is_selected, leadgen_subscribed_at, last_error'

function db(): DbClient {
  return serviceDb()
}

/**
 * A database error as text for logs, whatever shape it arrived in.
 * Leaves out Postgres's "Failing row contains (…)" detail, which would
 * print the (encrypted) token into the log.
 */
export function describeDbError(error: unknown, status?: number): string {
  const e = (error ?? {}) as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown }
  const parts: string[] = []
  if (typeof status === 'number') parts.push(`HTTP ${status}`)
  if (typeof error !== 'object' || error === null) parts.push(`body ${JSON.stringify(error)?.slice(0, 300)}`)
  if (typeof e.code === 'string' && e.code) parts.push(`code ${e.code}`)
  if (typeof e.message === 'string' && e.message) parts.push(e.message)
  if (typeof e.details === 'string' && e.details && !/failing row/i.test(e.details)) parts.push(`details: ${e.details.slice(0, 300)}`)
  if (typeof e.hint === 'string' && e.hint) parts.push(`hint: ${e.hint.slice(0, 200)}`)
  if (parts.length <= 1 && typeof error === 'object' && error !== null) {
    parts.push(`keys ${Object.keys(error).join(',') || '(none)'}`)
  }
  // PostgREST answers a write to a table missing from its schema cache with
  // a bare `404 {}`: the table exists (reads work) but PostgREST was never
  // reloaded after the migration that created it.
  if (status === 404 && typeof error === 'object' && error !== null && Object.keys(error).length === 0) {
    parts.push('PostgREST does not know this table yet: restart the postgrest service (or run the migrations again) so it reloads its schema')
  }
  return parts.join(' · ') || 'unknown error'
}

/** The account's live (non-disconnected) connection row, or null. */
export async function getConnectionRow(accountId: string, client: DbClient = db()): Promise<ConnectionRow | null> {
  const { data, error } = await client
    .from('meta_connections')
    .select(CONNECTION_COLUMNS)
    .eq('account_id', accountId)
    .neq('status', 'disconnected')
    .maybeSingle()
  if (error) throw new Error(`meta_connections lookup failed: ${describeDbError(error)}`)
  return (data as ConnectionRow | null) ?? null
}

/** The decrypted token (and app secret, when saved) of the account's live connection, or null. */
export async function getConnectionToken(accountId: string, client: DbClient = db()): Promise<{
  connection: ConnectionRow
  accessToken: string
  appSecret: string | null
} | null> {
  const connection = await getConnectionRow(accountId, client)
  if (!connection) return null
  return { connection, accessToken: decrypt(connection.access_token), appSecret: appSecretOf(connection) }
}

function appSecretOf(connection: Pick<ConnectionRow, 'app_secret'> | null): string | null {
  return connection?.app_secret ? decrypt(connection.app_secret) : null
}

/** The account's own Meta app secret (decrypted), or null. For Page-token Graph reads. */
export async function getAccountAppSecret(accountId: string, client: DbClient = db()): Promise<string | null> {
  const { data, error } = await client
    .from('meta_connections')
    .select('app_secret')
    .eq('account_id', accountId)
    .neq('status', 'disconnected')
    .maybeSingle()
  if (error) throw new Error(`meta_connections lookup failed: ${describeDbError(error)}`)
  return appSecretOf(data as { app_secret: string | null } | null)
}

export async function listAdAccountRows(accountId: string, client: DbClient = db()): Promise<AdAccountRow[]> {
  const { data, error } = await client
    .from('meta_ad_accounts')
    .select(AD_ACCOUNT_COLUMNS)
    .eq('account_id', accountId)
    .order('name', { ascending: true })
  if (error) throw new Error(`meta_ad_accounts lookup failed: ${error.message}`)
  return (data as AdAccountRow[] | null) ?? []
}

export async function listPageRows(accountId: string, client: DbClient = db()): Promise<PageRow[]> {
  const { data, error } = await client
    .from('meta_pages')
    .select(PAGE_COLUMNS)
    .eq('account_id', accountId)
    .order('name', { ascending: true })
  if (error) throw new Error(`meta_pages lookup failed: ${error.message}`)
  return (data as PageRow[] | null) ?? []
}

export function toView(
  connection: ConnectionRow | null,
  adAccounts: AdAccountRow[],
  pages: PageRow[],
): ConnectionView {
  const scopes = connection?.scopes ?? []
  return {
    status: connection?.status ?? 'not_connected',
    businessId: connection?.business_id ?? connection?.client_business_id ?? null,
    businessName: connection?.business_name ?? null,
    metaUserName: connection?.meta_user_name ?? null,
    tokenType: connection?.token_type ?? null,
    tokenExpiresAt: connection?.token_expires_at ?? null,
    scopes,
    missingScopes: connection
      ? { ads: missingScopes(scopes, META_SCOPES_FOR.ads), leads: missingScopes(scopes, META_SCOPES_FOR.leads) }
      : { ads: [], leads: [] },
    connectedAt: connection?.connected_at ?? null,
    lastCheckedAt: connection?.last_checked_at ?? null,
    lastError: connection?.last_error ?? null,
    appId: connection?.app_id ?? null,
    hasAppSecret: Boolean(connection?.app_secret),
    webhookVerifyToken: connection?.webhook_verify_token ?? null,
    adAccounts: connection ? adAccounts : [],
    pages: connection
      ? pages.map(({ page_access_token: _omit, ...p }) => {
          void _omit
          return { ...p, canReadLeads: pageCanReadLeads(p.tasks) }
        })
      : [],
  }
}

export async function getConnectionView(accountId: string, client: DbClient = db()): Promise<ConnectionView> {
  const connection = await getConnectionRow(accountId, client)
  if (!connection) return toView(null, [], [])
  const [adAccounts, pages] = await Promise.all([
    listAdAccountRows(accountId, client),
    listPageRows(accountId, client),
  ])
  return toView(connection, adAccounts, pages)
}

// ------------------------------------------------------------
// Connect
// ------------------------------------------------------------

export interface SaveConnectionInput {
  accountId: string
  userId: string
  accessToken: string
  tokenType: 'system_user' | 'user'
  expiresAt: Date | null
  scopes: string[]
  me: MetaMe
  business: MetaBusiness | null
  adAccounts: MetaAdAccount[]
  pages: MetaPage[]
  /** The Meta app that issued the token. */
  appId?: string | null
  /** The app's secret, plain; stored encrypted. null/undefined = none. */
  appSecret?: string | null
}

/** A random verify token for the Page leadgen webhook (URL-safe). */
export function newWebhookVerifyToken(): string {
  const bytes = new Uint8Array(24)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Store a freshly pasted token: replace it on the live connection (or
 * create one) and refresh the asset lists. Selections survive a
 * reconnect for assets the new token can still see; assets it can no
 * longer see are deselected. The webhook verify token is kept across
 * reconnects so the Meta app's webhook settings stay valid.
 */
export async function saveConnection(input: SaveConnectionInput, client: DbClient = db()): Promise<string> {
  const now = new Date().toISOString()
  const existing = await getConnectionRow(input.accountId, client)
  const fields = {
    app_id: input.appId ?? null,
    app_secret: input.appSecret ? encrypt(input.appSecret) : null,
    webhook_verify_token: existing?.webhook_verify_token ?? newWebhookVerifyToken(),
    meta_user_id: input.me.id,
    meta_user_name: input.me.name ?? null,
    business_id: input.business?.id ?? input.me.client_business_id ?? null,
    business_name: input.business?.name ?? null,
    client_business_id: input.me.client_business_id ?? null,
    token_type: input.tokenType,
    access_token: encrypt(input.accessToken),
    token_expires_at: input.expiresAt?.toISOString() ?? null,
    scopes: input.scopes,
    connected_by: input.userId,
    connected_at: now,
    last_checked_at: now,
    last_error: null,
  }

  let connectionId: string
  if (existing) {
    const { error, status } = await client
      .from('meta_connections')
      .update({ ...fields, status: existing.status === 'connected' ? 'connected' : 'pending' })
      .eq('id', existing.id)
      .eq('account_id', input.accountId)
    if (error) throw new Error(`Could not update the Meta connection: ${describeDbError(error, status)}`)
    connectionId = existing.id
  } else {
    // Drop any old disconnected row so history doesn't pile up.
    await client.from('meta_connections').delete().eq('account_id', input.accountId).eq('status', 'disconnected')
    // The id is chosen here so the save never depends on PostgREST echoing
    // the new row back (some deployments answered with an empty body).
    connectionId = globalThis.crypto.randomUUID()
    const { error, status } = await client
      .from('meta_connections')
      .insert({ ...fields, id: connectionId, account_id: input.accountId, status: 'pending' })
    if (error) throw new Error(`Could not save the Meta connection: ${describeDbError(error, status)}`)
  }

  // Ad accounts: upsert what the token sees, deselect what it no longer does.
  const adRows = input.adAccounts.map((a) => ({
    account_id: input.accountId,
    connection_id: connectionId,
    ad_account_id: a.id,
    name: a.name ?? null,
    currency: a.currency ?? null,
    timezone_name: a.timezone_name ?? null,
    account_status: typeof a.account_status === 'number' ? a.account_status : null,
    business_id: a.business?.id ?? null,
  }))
  if (adRows.length) {
    const { error } = await client.from('meta_ad_accounts').upsert(adRows, { onConflict: 'account_id,ad_account_id' })
    if (error) throw new Error(`Could not save ad accounts: ${describeDbError(error)}`)
  }
  const seenAds = new Set(input.adAccounts.map((a) => a.id))
  const currentAds = await listAdAccountRows(input.accountId, client)
  const goneAds = currentAds.filter((a) => !seenAds.has(a.ad_account_id)).map((a) => a.id)
  if (goneAds.length) {
    await client.from('meta_ad_accounts').delete().eq('account_id', input.accountId).in('id', goneAds)
  }

  // Pages: same, and keep each Page token fresh (encrypted).
  const pageRows = input.pages.map((p) => ({
    account_id: input.accountId,
    connection_id: connectionId,
    page_id: p.id,
    name: p.name ?? null,
    page_access_token: p.access_token ? encrypt(p.access_token) : null,
    tasks: p.tasks ?? [],
  }))
  if (pageRows.length) {
    const { error } = await client.from('meta_pages').upsert(pageRows, { onConflict: 'account_id,page_id' })
    if (error) throw new Error(`Could not save Pages: ${describeDbError(error)}`)
  }
  const seenPages = new Set(input.pages.map((p) => p.id))
  const currentPages = await listPageRows(input.accountId, client)
  const gonePages = currentPages.filter((p) => !seenPages.has(p.page_id)).map((p) => p.id)
  if (gonePages.length) {
    await client.from('meta_pages').delete().eq('account_id', input.accountId).in('id', gonePages)
  }
  return connectionId
}

/**
 * Connect with a pasted token: check it with Meta, discover the business,
 * ad accounts and Pages it can see, and store everything (token and app
 * secret encrypted). Nothing is selected yet. Throws MetaApiError when
 * Meta rejects the token or the secret.
 */
export async function connectWithToken(
  input: { accountId: string; userId: string; accessToken: string; appSecret: string | null },
  client: DbClient = db(),
): Promise<string> {
  const { accessToken, appSecret } = input
  const info = await inspectToken(accessToken, appSecret)

  let business: MetaBusiness | null = null
  const businessIds: string[] = []
  if (info.me.client_business_id) {
    businessIds.push(info.me.client_business_id)
    business = await getBusiness(info.me.client_business_id, accessToken, appSecret).catch(() => ({
      id: info.me.client_business_id!,
    }))
  } else {
    const businesses = await listBusinesses(accessToken, appSecret).catch(() => [])
    business = businesses[0] ?? null
    businessIds.push(...businesses.map((b) => b.id))
  }

  const [adAccounts, pages] = await Promise.all([
    listAdAccounts({ accessToken, appSecret, businessIds }),
    listPages(accessToken, appSecret),
  ])

  return saveConnection(
    {
      accountId: input.accountId,
      userId: input.userId,
      accessToken,
      tokenType: info.tokenType,
      expiresAt: info.expiresAt,
      scopes: info.scopes,
      me: info.me,
      business,
      adAccounts,
      pages,
      appId: info.appId,
      appSecret,
    },
    client,
  )
}

// ------------------------------------------------------------
// Select assets
// ------------------------------------------------------------

export interface PageSelectionResult {
  pageId: string
  name: string | null
  ok: boolean
  /** Key under Api.meta.errors when !ok. */
  errorKey?: string
  detail?: string
}

/**
 * Apply the admin's asset choice. Newly selected Pages are subscribed to
 * the leadgen webhook with their Page token; deselected ones are
 * unsubscribed. A Page that fails to subscribe stays unselected and the
 * reason comes back per Page.
 */
export async function applySelection(
  args: { accountId: string; adAccountIds: string[]; pageIds: string[] },
  client: DbClient = db(),
): Promise<{ pages: PageSelectionResult[] }> {
  const connection = await getConnectionRow(args.accountId, client)
  if (!connection) throw new MetaConnectionMissingError()
  const appSecret = appSecretOf(connection)

  // Ad accounts: a plain flag.
  const ads = await listAdAccountRows(args.accountId, client)
  const wantAds = new Set(args.adAccountIds)
  for (const a of ads) {
    const sel = wantAds.has(a.ad_account_id)
    if (sel !== a.is_selected) {
      const { error } = await client
        .from('meta_ad_accounts')
        .update({ is_selected: sel })
        .eq('id', a.id)
        .eq('account_id', args.accountId)
      if (error) throw new Error(`Could not update ad account ${a.ad_account_id}: ${error.message}`)
    }
  }

  const pages = await listPageRows(args.accountId, client)
  const wantPages = new Set(args.pageIds)
  const results: PageSelectionResult[] = []
  for (const p of pages) {
    const want = wantPages.has(p.page_id)
    if (want && !p.is_selected) {
      results.push(await selectPage(args.accountId, p, appSecret, client))
    } else if (!want && p.is_selected) {
      if (p.page_access_token) {
        try {
          await unsubscribePage({ pageId: p.page_id, pageAccessToken: decrypt(p.page_access_token), appSecret })
        } catch (err) {
          console.warn('[meta] unsubscribe failed (continuing):', p.page_id, (err as Error).message)
        }
      }
      await client
        .from('meta_pages')
        .update({ is_selected: false, leadgen_subscribed_at: null, last_error: null })
        .eq('id', p.id)
        .eq('account_id', args.accountId)
    }
  }

  const anySelected = wantAds.size > 0 || pages.some((p) => wantPages.has(p.page_id))
  await client
    .from('meta_connections')
    .update({ status: anySelected ? 'connected' : 'pending' })
    .eq('id', connection.id)
    .eq('account_id', args.accountId)

  return { pages: results }
}

async function selectPage(
  accountId: string,
  page: PageRow,
  appSecret: string | null,
  client: DbClient,
): Promise<PageSelectionResult> {
  const fail = async (errorKey: string, detail: string): Promise<PageSelectionResult> => {
    await client
      .from('meta_pages')
      .update({ is_selected: false, last_error: detail.slice(0, 500) })
      .eq('id', page.id)
      .eq('account_id', accountId)
    return { pageId: page.page_id, name: page.name, ok: false, errorKey, detail }
  }

  if (!page.page_access_token) return fail('page_task', 'Meta gave no Page access token for this Page.')
  if (!pageCanReadLeads(page.tasks)) return fail('page_task', `Page tasks: ${page.tasks.join(', ')}`)

  // Claim the Page first: the unique index makes a Page that another
  // workspace already selected fail here, before we touch Meta.
  const { error: claimErr } = await client
    .from('meta_pages')
    .update({ is_selected: true, last_error: null })
    .eq('id', page.id)
    .eq('account_id', accountId)
  if (claimErr) {
    if (/duplicate|unique|23505/i.test(`${claimErr.message} ${(claimErr as { code?: string }).code ?? ''}`)) {
      return fail('page_taken', claimErr.message)
    }
    return fail('unknown', claimErr.message)
  }

  try {
    await subscribePageToLeadgen({ pageId: page.page_id, pageAccessToken: decrypt(page.page_access_token), appSecret })
  } catch (err) {
    const why = explainMetaAdsError(err)
    return fail(why.key, why.detail)
  }
  await client
    .from('meta_pages')
    .update({ leadgen_subscribed_at: new Date().toISOString(), last_error: null })
    .eq('id', page.id)
    .eq('account_id', accountId)
  return { pageId: page.page_id, name: page.name, ok: true }
}

// ------------------------------------------------------------
// Disconnect
// ------------------------------------------------------------

/**
 * Unsubscribe every selected Page, delete the stored tokens and asset
 * rows, and mark the connection disconnected. Historical leads and
 * insights are kept (they hang off account_id, not the connection).
 */
export async function disconnect(accountId: string, client: DbClient = db()): Promise<{ unsubscribeFailures: number }> {
  const connection = await getConnectionRow(accountId, client)
  if (!connection) return { unsubscribeFailures: 0 }
  const appSecret = appSecretOf(connection)
  const pages = await listPageRows(accountId, client)
  let unsubscribeFailures = 0
  for (const p of pages.filter((x) => x.is_selected && x.page_access_token)) {
    try {
      await unsubscribePage({ pageId: p.page_id, pageAccessToken: decrypt(p.page_access_token!), appSecret })
    } catch (err) {
      unsubscribeFailures++
      console.warn('[meta] unsubscribe on disconnect failed:', p.page_id, (err as Error).message)
    }
  }
  await client.from('meta_pages').delete().eq('account_id', accountId)
  await client.from('meta_ad_accounts').delete().eq('account_id', accountId)
  const { error } = await client
    .from('meta_connections')
    .update({
      status: 'disconnected',
      // The column is NOT NULL; overwrite the ciphertext with an
      // unusable marker so no token survives a disconnect.
      access_token: 'revoked',
      app_secret: null,
      webhook_verify_token: null,
      scopes: [],
      last_error: null,
    })
    .eq('id', connection.id)
    .eq('account_id', accountId)
  if (error) throw new Error(`Could not disconnect Meta: ${error.message}`)
  return { unsubscribeFailures }
}

// ------------------------------------------------------------
// Health
// ------------------------------------------------------------

export interface MetaHealth {
  state: 'not_connected' | 'healthy' | 'needs_attention' | 'broken' | 'unavailable'
  tokenValid: boolean | null
  tokenExpiresAt: string | null
  missingScopes: { ads: string[]; leads: string[] }
  selectedAdAccounts: number
  selectedPages: number
  pagesSubscribed: number
  /** Selected pages Meta says are NOT subscribed (or that have no Page token). */
  pagesUnsubscribed: { pageId: string; name: string | null }[]
  problems: string[]
}

/**
 * Check the token (with /debug_token when the account saved its app
 * secret, else by calling /me and /me/permissions with it), the granted
 * scopes, and that every selected Page still has the app's leadgen
 * subscription. Stores the result's
 * error summary on the connection so the Settings page can show it
 * without calling Meta.
 */
export async function checkHealth(accountId: string, client: DbClient = db()): Promise<MetaHealth> {
  const empty: MetaHealth = {
    state: 'not_connected',
    tokenValid: null,
    tokenExpiresAt: null,
    missingScopes: { ads: [], leads: [] },
    selectedAdAccounts: 0,
    selectedPages: 0,
    pagesSubscribed: 0,
    pagesUnsubscribed: [],
    problems: [],
  }
  const connection = await getConnectionRow(accountId, client)
  if (!connection) return empty
  const accessToken = decrypt(connection.access_token)
  const appSecret = appSecretOf(connection)
  const appId = connection.app_id
  const [ads, pages] = await Promise.all([listAdAccountRows(accountId, client), listPageRows(accountId, client)])
  const selectedPages = pages.filter((p) => p.is_selected)
  const health: MetaHealth = {
    ...empty,
    selectedAdAccounts: ads.filter((a) => a.is_selected).length,
    selectedPages: selectedPages.length,
    tokenExpiresAt: connection.token_expires_at,
  }
  let scopes = connection.scopes
  try {
    if (appId && appSecret) {
      const info = await debugToken({ inputToken: accessToken, appId, appSecret })
      health.tokenValid = info.is_valid
      if (info.scopes) scopes = info.scopes
      if (info.expires_at && info.expires_at > 0) health.tokenExpiresAt = new Date(info.expires_at * 1000).toISOString()
    } else {
      // No app secret: a successful /me proves the token still works.
      await getMe(accessToken)
      health.tokenValid = true
      const granted = await getGrantedScopes(accessToken).catch(() => null)
      if (granted?.length) scopes = granted
    }
    if (!health.tokenValid) health.problems.push('token_invalid')
  } catch (err) {
    if (err instanceof MetaApiError && err.isAuthError) {
      health.tokenValid = false
      health.problems.push('token_invalid')
    } else {
      return { ...health, state: 'unavailable', problems: ['meta_unavailable'] }
    }
  }
  health.missingScopes = { ads: missingScopes(scopes, META_SCOPES_FOR.ads), leads: missingScopes(scopes, META_SCOPES_FOR.leads) }
  if (health.missingScopes.ads.length || health.missingScopes.leads.length) health.problems.push('missing_permission')

  for (const p of selectedPages) {
    // Without the app id we can't tell which subscription is ours: skip.
    if (!appId) continue
    const ok = p.page_access_token
      ? await pageLeadgenSubscribed({ pageId: p.page_id, pageAccessToken: decrypt(p.page_access_token), appId, appSecret })
      : false
    // null = Meta wouldn't say (permission hiccup): don't cry wolf.
    if (ok === true) health.pagesSubscribed++
    else if (ok === false) health.pagesUnsubscribed.push({ pageId: p.page_id, name: p.name })
  }
  if (health.pagesUnsubscribed.length) health.problems.push('page_unsubscribed')
  if (health.tokenExpiresAt && new Date(health.tokenExpiresAt).getTime() - Date.now() < 7 * 24 * 3600 * 1000) {
    health.problems.push('token_expiring')
  }

  health.state =
    health.tokenValid === false
      ? 'broken'
      : health.problems.length
        ? 'needs_attention'
        : 'healthy'

  await client
    .from('meta_connections')
    .update({
      last_checked_at: new Date().toISOString(),
      scopes,
      status: health.tokenValid === false ? 'error' : connection.status === 'error' ? 'connected' : connection.status,
      last_error: health.problems.length ? health.problems.join(',') : null,
    })
    .eq('id', connection.id)
    .eq('account_id', accountId)

  return health
}

export class MetaConnectionMissingError extends Error {
  constructor() {
    super('Meta is not connected for this workspace.')
    this.name = 'MetaConnectionMissingError'
  }
}
