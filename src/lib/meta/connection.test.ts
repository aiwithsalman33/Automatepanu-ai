import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from './graph'
import { makeFakeDb, type Row, type Tables } from './testing/fake-db'

vi.mock('@/lib/db/server', () => ({ serviceDb: () => fakeDb }))

const assetMocks = vi.hoisted(() => ({
  subscribePageToLeadgen: vi.fn(async () => {}),
  unsubscribePage: vi.fn(async () => {}),
  pageLeadgenSubscribed: vi.fn<(args: { pageId: string }) => Promise<boolean | null>>(async () => true),
  listBusinesses: vi.fn(async () => [{ id: 'biz-1', name: 'Sharma Interiors' }]),
  getBusiness: vi.fn(async () => ({ id: 'biz-1', name: 'Sharma Interiors' })),
  listAdAccounts: vi.fn(async () => [{ id: 'act_1', name: 'Main' }]),
  listPages: vi.fn(async () => [{ id: '10', name: 'Page 10', access_token: 'page-token-10', tasks: ['ADVERTISE'] }]),
}))
vi.mock('./assets', async (importActual) => ({ ...(await importActual<typeof import('./assets')>()), ...assetMocks }))

const tokenMocks = vi.hoisted(() => ({
  debugToken: vi.fn(),
  getMe: vi.fn(async () => ({ id: 'su-1', name: 'CRM integration' })),
  getGrantedScopes: vi.fn(async () => [] as string[]),
  inspectToken: vi.fn(),
}))
vi.mock('./token', () => tokenMocks)

import {
  applySelection,
  checkHealth,
  connectWithToken,
  describeDbError,
  disconnect,
  getAccountAppSecret,
  getConnectionView,
  saveConnection,
  toView,
} from './connection'

const APP_SECRET = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'

let tables: Tables
let fakeDb: DbClient

const A = 'acct-a'
const B = 'acct-b'

function connectionRow(accountId: string, extra: Row = {}): Row {
  return {
    id: `conn-${accountId}`,
    account_id: accountId,
    meta_user_id: 'u',
    meta_user_name: 'Owner',
    business_id: 'biz',
    business_name: 'Biz',
    client_business_id: 'biz',
    token_type: 'system_user',
    access_token: encrypt(`token-${accountId}`),
    token_expires_at: null,
    scopes: ['ads_read', 'leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_show_list'],
    status: 'connected',
    connected_at: '2026-12-01T00:00:00Z',
    last_checked_at: null,
    last_error: null,
    app_id: '111',
    app_secret: encrypt(APP_SECRET),
    webhook_verify_token: 'f'.repeat(48),
    ...extra,
  }
}

function pageRow(accountId: string, pageId: string, extra: Row = {}): Row {
  return {
    id: `page-${accountId}-${pageId}`,
    account_id: accountId,
    page_id: pageId,
    name: `Page ${pageId}`,
    page_access_token: encrypt(`page-token-${pageId}`),
    tasks: ['ADVERTISE'],
    is_selected: false,
    leadgen_subscribed_at: null,
    last_error: null,
    ...extra,
  }
}

beforeEach(() => {
  const fake = makeFakeDb({ meta_connections: [], meta_ad_accounts: [], meta_pages: [] })
  tables = fake.tables
  fakeDb = fake.db
  assetMocks.subscribePageToLeadgen.mockImplementation(async () => {})
  assetMocks.unsubscribePage.mockImplementation(async () => {})
  assetMocks.pageLeadgenSubscribed.mockImplementation(async () => true)
})

describe('toView', () => {
  it('never carries a token to the browser', () => {
    const conn = connectionRow(A)
    const view = toView(conn as never, [], [pageRow(A, '10') as never])
    const text = JSON.stringify(view)
    expect(text).not.toContain(String(conn.access_token))
    expect(text).not.toContain('page_access_token')
    expect(view.pages[0]).toMatchObject({ page_id: '10', canReadLeads: true })
  })

  it('reports missing scopes per feature, and nothing when not connected', () => {
    const view = toView(connectionRow(A, { scopes: ['ads_management'] }) as never, [], [])
    expect(view.missingScopes.ads).toEqual([])
    expect(view.missingScopes.leads).toContain('leads_retrieval')
    expect(toView(null, [], [])).toMatchObject({ status: 'not_connected', adAccounts: [], pages: [] })
  })
})

describe('describeDbError', () => {
  it('reads PostgREST errors and never echoes the failing row', () => {
    const text = describeDbError(
      { code: '23502', message: 'null value in column "x"', details: 'Failing row contains (enc:token, …).', hint: null },
      400,
    )
    expect(text).toBe('HTTP 400 · code 23502 · null value in column "x"')
  })

  it('still says something useful for odd shapes', () => {
    expect(describeDbError({ error: 'nope' }, 502)).toBe('HTTP 502 · keys error')
    expect(describeDbError('Bad gateway', 502)).toBe('HTTP 502 · body "Bad gateway"')
    expect(describeDbError([], 400)).toBe('HTTP 400 · keys (none)')
  })

  it('names the stale PostgREST schema cache behind a bare 404', () => {
    const text = describeDbError({}, 404)
    expect(text.startsWith('HTTP 404 · keys (none) · ')).toBe(true)
    expect(text).toContain('restart the postgrest service')
  })
})

describe('saveConnection', () => {
  const base = {
    accountId: A,
    userId: 'user-1',
    accessToken: 'plain-token',
    tokenType: 'system_user' as const,
    expiresAt: null,
    scopes: ['ads_read'],
    me: { id: 'su', name: 'SU', client_business_id: 'biz' },
    business: { id: 'biz', name: 'Biz' },
  }

  it('stores tokens encrypted and only touches its own account', async () => {
    tables.meta_pages.push(pageRow(B, '10', { is_selected: true }))
    await saveConnection({
      ...base,
      adAccounts: [{ id: 'act_1', name: 'One' }],
      pages: [{ id: '10', name: 'Shop', access_token: 'page-plain', tasks: ['ADVERTISE'] }],
    })
    const conn = tables.meta_connections[0]
    expect(conn).toMatchObject({ account_id: A, status: 'pending', token_type: 'system_user' })
    expect(conn.access_token).not.toBe('plain-token')
    expect(decrypt(String(conn.access_token))).toBe('plain-token')

    const myPage = tables.meta_pages.find((p) => p.account_id === A)!
    expect(myPage.page_access_token).not.toBe('page-plain')
    expect(decrypt(String(myPage.page_access_token))).toBe('page-plain')
    // B's selected Page row is untouched.
    expect(tables.meta_pages.find((p) => p.account_id === B)).toMatchObject({ is_selected: true })
  })

  it('on reconnect keeps selections that are still visible and drops the rest', async () => {
    tables.meta_connections.push(connectionRow(A))
    tables.meta_ad_accounts.push(
      { id: 'ad-1', account_id: A, ad_account_id: 'act_1', is_selected: true },
      { id: 'ad-2', account_id: A, ad_account_id: 'act_2', is_selected: true },
    )
    await saveConnection({ ...base, adAccounts: [{ id: 'act_1' }], pages: [] })
    expect(tables.meta_ad_accounts.map((a) => [a.ad_account_id, a.is_selected])).toEqual([['act_1', true]])
    expect(tables.meta_connections).toHaveLength(1)
    expect(tables.meta_connections[0].status).toBe('connected')
  })
})

describe('applySelection', () => {
  beforeEach(() => {
    tables.meta_connections.push(connectionRow(A, { status: 'pending' }))
    tables.meta_ad_accounts.push({ id: 'ad-1', account_id: A, ad_account_id: 'act_1', is_selected: false })
  })

  it('subscribes newly picked Pages with the decrypted Page token', async () => {
    tables.meta_pages.push(pageRow(A, '10'))
    const out = await applySelection({ accountId: A, adAccountIds: ['act_1'], pageIds: ['10'] })
    expect(out.pages).toEqual([{ pageId: '10', name: 'Page 10', ok: true }])
    expect(assetMocks.subscribePageToLeadgen).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: '10', pageAccessToken: 'page-token-10' }),
    )
    expect(tables.meta_pages[0]).toMatchObject({ is_selected: true, leadgen_subscribed_at: expect.any(String) })
    expect(tables.meta_ad_accounts[0].is_selected).toBe(true)
    expect(tables.meta_connections[0].status).toBe('connected')
  })

  it('refuses a Page without the Advertise task before calling Meta', async () => {
    tables.meta_pages.push(pageRow(A, '10', { tasks: ['ANALYZE'] }))
    const out = await applySelection({ accountId: A, adAccountIds: [], pageIds: ['10'] })
    expect(out.pages[0]).toMatchObject({ ok: false, errorKey: 'page_task' })
    expect(assetMocks.subscribePageToLeadgen).not.toHaveBeenCalled()
    expect(tables.meta_pages[0].is_selected).toBe(false)
  })

  it('refuses a Page another workspace already captures leads from', async () => {
    tables.meta_pages.push(pageRow(B, '10', { is_selected: true }), pageRow(A, '10'))
    const out = await applySelection({ accountId: A, adAccountIds: [], pageIds: ['10'] })
    expect(out.pages[0]).toMatchObject({ ok: false, errorKey: 'page_taken' })
    expect(assetMocks.subscribePageToLeadgen).not.toHaveBeenCalled()
    expect(tables.meta_pages.find((p) => p.account_id === B)!.is_selected).toBe(true)
  })

  it('explains a Leads Access Manager refusal from Meta', async () => {
    tables.meta_pages.push(pageRow(A, '10'))
    assetMocks.subscribePageToLeadgen.mockRejectedValueOnce(
      new MetaApiError('User does not have leads access (Leads Access Manager)', { code: 200, httpStatus: 403 }),
    )
    const out = await applySelection({ accountId: A, adAccountIds: [], pageIds: ['10'] })
    expect(out.pages[0]).toMatchObject({ ok: false, errorKey: 'lead_access' })
    expect(tables.meta_pages[0]).toMatchObject({ is_selected: false, last_error: expect.stringContaining('leads access') })
  })

  it('unsubscribes deselected Pages', async () => {
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true, leadgen_subscribed_at: 'x' }))
    await applySelection({ accountId: A, adAccountIds: [], pageIds: [] })
    expect(assetMocks.unsubscribePage).toHaveBeenCalledWith(expect.objectContaining({ pageId: '10' }))
    expect(tables.meta_pages[0]).toMatchObject({ is_selected: false, leadgen_subscribed_at: null })
    expect(tables.meta_connections[0].status).toBe('pending')
  })

  it('needs a connection', async () => {
    await expect(applySelection({ accountId: B, adAccountIds: [], pageIds: [] })).rejects.toThrow(/not connected/)
  })
})

describe('disconnect', () => {
  it('unsubscribes Pages, wipes tokens and assets, and leaves other accounts alone', async () => {
    tables.meta_connections.push(connectionRow(A), connectionRow(B))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }), pageRow(B, '20', { is_selected: true }))
    tables.meta_ad_accounts.push(
      { id: 'ad-a', account_id: A, ad_account_id: 'act_1' },
      { id: 'ad-b', account_id: B, ad_account_id: 'act_2' },
    )
    assetMocks.unsubscribePage.mockRejectedValueOnce(new Error('meta down'))

    const out = await disconnect(A)
    expect(out.unsubscribeFailures).toBe(1)
    expect(assetMocks.unsubscribePage).toHaveBeenCalledTimes(1)
    expect(tables.meta_pages.map((p) => p.account_id)).toEqual([B])
    expect(tables.meta_ad_accounts.map((p) => p.account_id)).toEqual([B])
    const a = tables.meta_connections.find((c) => c.account_id === A)!
    expect(a).toMatchObject({ status: 'disconnected', access_token: 'revoked', app_secret: null, webhook_verify_token: null, scopes: [] })
    expect(tables.meta_connections.find((c) => c.account_id === B)!.status).toBe('connected')
    expect((await getConnectionView(A)).status).toBe('not_connected')
  })
})

describe('checkHealth', () => {
  it('is not_connected without a connection', async () => {
    expect((await checkHealth(A)).state).toBe('not_connected')
    expect(tokenMocks.debugToken).not.toHaveBeenCalled()
  })

  it('is healthy when the token, scopes and subscriptions check out', async () => {
    tables.meta_connections.push(connectionRow(A))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }))
    tokenMocks.debugToken.mockResolvedValue({ is_valid: true, scopes: connectionRow(A).scopes })
    const h = await checkHealth(A)
    expect(h).toMatchObject({ state: 'healthy', tokenValid: true, pagesSubscribed: 1, problems: [] })
    expect(tokenMocks.debugToken).toHaveBeenCalledWith(expect.objectContaining({ inputToken: `token-${A}` }))
  })

  it('flags a Page Meta says is unsubscribed, but not one Meta would not report on', async () => {
    tables.meta_connections.push(connectionRow(A))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }), pageRow(A, '11', { is_selected: true }))
    tokenMocks.debugToken.mockResolvedValue({ is_valid: true, scopes: connectionRow(A).scopes })
    assetMocks.pageLeadgenSubscribed.mockImplementation(async (args) => (args.pageId === '10' ? false : null))
    const h = await checkHealth(A)
    expect(h.state).toBe('needs_attention')
    expect(h.pagesUnsubscribed).toEqual([{ pageId: '10', name: 'Page 10' }])
    expect(h.problems).toEqual(['page_unsubscribed'])
  })

  it('is broken when Meta rejects the token, and records it', async () => {
    tables.meta_connections.push(connectionRow(A))
    tokenMocks.debugToken.mockResolvedValue({ is_valid: false })
    const h = await checkHealth(A)
    expect(h.state).toBe('broken')
    expect(h.problems).toContain('token_invalid')
    expect(tables.meta_connections[0]).toMatchObject({ status: 'error', last_error: expect.stringContaining('token_invalid') })
  })

  it('is unavailable when Meta cannot be reached', async () => {
    tables.meta_connections.push(connectionRow(A))
    tokenMocks.debugToken.mockRejectedValue(new MetaApiError('down', { code: 2, httpStatus: 503 }))
    expect(await checkHealth(A)).toMatchObject({ state: 'unavailable', problems: ['meta_unavailable'] })
  })

  it('warns when a user token expires within a week', async () => {
    tables.meta_connections.push(connectionRow(A, { token_type: 'user' }))
    tokenMocks.debugToken.mockResolvedValue({
      is_valid: true,
      scopes: connectionRow(A).scopes,
      expires_at: Math.floor(Date.now() / 1000) + 2 * 24 * 3600,
    })
    expect((await checkHealth(A)).problems).toEqual(['token_expiring'])
  })
})

describe('connectWithToken', () => {
  beforeEach(() => {
    tokenMocks.inspectToken.mockResolvedValue({
      me: { id: 'su-1', name: 'CRM integration' },
      appId: '111',
      tokenType: 'system_user',
      expiresAt: null,
      scopes: ['ads_read', 'leads_retrieval'],
    })
  })

  it('checks the token, stores it and the app secret encrypted, and lists assets', async () => {
    await connectWithToken({ accountId: A, userId: 'u1', accessToken: 'EAAtoken-123', appSecret: APP_SECRET })
    expect(tokenMocks.inspectToken).toHaveBeenCalledWith('EAAtoken-123', APP_SECRET)
    const row = tables.meta_connections[0]
    expect(row).toMatchObject({ account_id: A, app_id: '111', status: 'pending', business_name: 'Sharma Interiors' })
    expect(row.access_token).not.toContain('EAAtoken')
    expect(decrypt(row.access_token as string)).toBe('EAAtoken-123')
    expect(decrypt(row.app_secret as string)).toBe(APP_SECRET)
    expect(row.webhook_verify_token).toMatch(/^[a-f0-9]{48}$/)
    expect(tables.meta_ad_accounts.map((a) => a.ad_account_id)).toEqual(['act_1'])
    expect(tables.meta_pages.map((p) => p.page_id)).toEqual(['10'])
    expect(await getAccountAppSecret(A)).toBe(APP_SECRET)
    expect(await getAccountAppSecret(B)).toBeNull()
  })

  it('works without an app secret and keeps the verify token across reconnects', async () => {
    await connectWithToken({ accountId: A, userId: 'u1', accessToken: 'EAAtoken-1', appSecret: APP_SECRET })
    const verify = tables.meta_connections[0].webhook_verify_token
    await connectWithToken({ accountId: A, userId: 'u1', accessToken: 'EAAtoken-2', appSecret: null })
    expect(tables.meta_connections).toHaveLength(1)
    expect(tables.meta_connections[0]).toMatchObject({ app_secret: null, webhook_verify_token: verify })
    expect(decrypt(tables.meta_connections[0].access_token as string)).toBe('EAAtoken-2')
  })

  it('stores nothing when Meta rejects the token', async () => {
    tokenMocks.inspectToken.mockRejectedValue(new MetaApiError('bad token', { code: 190, httpStatus: 400 }))
    await expect(connectWithToken({ accountId: A, userId: 'u1', accessToken: 'EAAbad-token', appSecret: null })).rejects.toThrow()
    expect(tables.meta_connections).toHaveLength(0)
  })

  it('the view says whether a secret is saved but never carries it', async () => {
    tables.meta_connections.push(connectionRow(A))
    const view = await getConnectionView(A)
    expect(view).toMatchObject({ hasAppSecret: true, appId: '111', webhookVerifyToken: 'f'.repeat(48) })
    expect(JSON.stringify(view)).not.toContain(APP_SECRET)
  })
})

describe('checkHealth without an app secret', () => {
  it('checks the token with /me and skips the subscription check', async () => {
    tables.meta_connections.push(connectionRow(A, { app_secret: null, app_id: null }))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }))
    const h = await checkHealth(A)
    expect(tokenMocks.debugToken).not.toHaveBeenCalled()
    expect(tokenMocks.getMe).toHaveBeenCalledWith(`token-${A}`)
    expect(h).toMatchObject({ state: 'healthy', tokenValid: true, pagesSubscribed: 0, pagesUnsubscribed: [] })
  })

  it('is broken when Meta rejects the token', async () => {
    tables.meta_connections.push(connectionRow(A, { app_secret: null }))
    tokenMocks.getMe.mockRejectedValueOnce(new MetaApiError('expired', { code: 190, httpStatus: 400 }))
    expect((await checkHealth(A)).state).toBe('broken')
  })
})
