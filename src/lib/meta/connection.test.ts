import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from './graph'

vi.mock('@/lib/db/server', () => ({ serviceDb: () => fakeDb }))

const assetMocks = vi.hoisted(() => ({
  subscribePageToLeadgen: vi.fn(async () => {}),
  unsubscribePage: vi.fn(async () => {}),
  pageLeadgenSubscribed: vi.fn<(args: { pageId: string }) => Promise<boolean | null>>(async () => true),
}))
vi.mock('./assets', async (importActual) => ({ ...(await importActual<typeof import('./assets')>()), ...assetMocks }))

const oauthMocks = vi.hoisted(() => ({ debugToken: vi.fn() }))
vi.mock('./oauth', () => oauthMocks)

import { applySelection, checkHealth, disconnect, getConnectionView, saveConnection, toView } from './connection'

// ---------------------------------------------------------------
// A tiny in-memory stand-in for the PostgREST client: enough of the
// query builder for connection.ts, plus the one unique index that
// matters (a Page can be selected by only one workspace).
// ---------------------------------------------------------------

type Row = Record<string, unknown>
let tables: Record<string, Row[]>
let seq = 0
let fakeDb: DbClient

function makeDb(): DbClient {
  function builder(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select'
    let patch: Row = {}
    let inserted: Row[] = []
    let onConflict: string[] = []

    const rows = () => (tables[table] ??= [])
    const matching = () => rows().filter((r) => filters.every((f) => f(r)))

    function uniqueViolation(): { message: string; code: string } | null {
      if (table !== 'meta_pages') return null
      const selected = rows().filter((r) => r.is_selected)
      const ids = selected.map((r) => r.page_id)
      return new Set(ids).size !== ids.length
        ? { message: 'duplicate key value violates unique constraint "meta_pages_selected_page_uniq"', code: '23505' }
        : null
    }

    function run(): { data: unknown; error: unknown } {
      if (op === 'select') return { data: matching(), error: null }
      if (op === 'delete') {
        const keep = rows().filter((r) => !filters.every((f) => f(r)))
        tables[table] = keep
        return { data: null, error: null }
      }
      if (op === 'update') {
        const targets = matching()
        const before = targets.map((r) => ({ ...r }))
        targets.forEach((r) => Object.assign(r, patch))
        const err = uniqueViolation()
        if (err) targets.forEach((r, i) => Object.assign(r, before[i]))
        return { data: null, error: err }
      }
      if (op === 'insert') {
        const made = inserted.map((r) => ({ id: `id-${++seq}`, is_selected: false, ...r }))
        rows().push(...made)
        return { data: made, error: null }
      }
      // upsert
      for (const r of inserted) {
        const hit = rows().find((x) => onConflict.every((k) => x[k] === r[k]))
        if (hit) Object.assign(hit, r)
        else rows().push({ id: `id-${++seq}`, is_selected: false, leadgen_subscribed_at: null, last_error: null, ...r })
      }
      return { data: null, error: null }
    }

    const b: Record<string, unknown> = {
      select: () => b,
      order: () => b,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
      update: (p: Row) => ((op = 'update'), (patch = p), b),
      delete: () => ((op = 'delete'), b),
      insert: (r: Row | Row[]) => ((op = 'insert'), (inserted = Array.isArray(r) ? r : [r]), b),
      upsert: (r: Row[], o: { onConflict: string }) => (
        (op = 'upsert'), (inserted = r), (onConflict = o.onConflict.split(',')), b
      ),
      maybeSingle: async () => {
        const { data, error } = run()
        return { data: Array.isArray(data) ? (data[0] ?? null) : data, error }
      },
      single: async () => {
        const { data, error } = run()
        return { data: Array.isArray(data) ? data[0] : data, error }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        try {
          return Promise.resolve(resolve(run()))
        } catch (e) {
          return reject(e)
        }
      },
    }
    return b
  }
  return { from: (t: string) => builder(t) } as unknown as DbClient
}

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
  seq = 0
  tables = { meta_connections: [], meta_ad_accounts: [], meta_pages: [] }
  fakeDb = makeDb()
  vi.stubEnv('META_APP_ID', '111')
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
    expect(a).toMatchObject({ status: 'disconnected', access_token: 'revoked', scopes: [] })
    expect(tables.meta_connections.find((c) => c.account_id === B)!.status).toBe('connected')
    expect((await getConnectionView(A)).status).toBe('not_connected')
  })
})

describe('checkHealth', () => {
  it('is not_connected without a connection', async () => {
    expect((await checkHealth(A)).state).toBe('not_connected')
    expect(oauthMocks.debugToken).not.toHaveBeenCalled()
  })

  it('is healthy when the token, scopes and subscriptions check out', async () => {
    tables.meta_connections.push(connectionRow(A))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }))
    oauthMocks.debugToken.mockResolvedValue({ is_valid: true, scopes: connectionRow(A).scopes })
    const h = await checkHealth(A)
    expect(h).toMatchObject({ state: 'healthy', tokenValid: true, pagesSubscribed: 1, problems: [] })
    expect(oauthMocks.debugToken).toHaveBeenCalledWith(expect.objectContaining({ inputToken: `token-${A}` }))
  })

  it('flags a Page Meta says is unsubscribed, but not one Meta would not report on', async () => {
    tables.meta_connections.push(connectionRow(A))
    tables.meta_pages.push(pageRow(A, '10', { is_selected: true }), pageRow(A, '11', { is_selected: true }))
    oauthMocks.debugToken.mockResolvedValue({ is_valid: true, scopes: connectionRow(A).scopes })
    assetMocks.pageLeadgenSubscribed.mockImplementation(async (args) => (args.pageId === '10' ? false : null))
    const h = await checkHealth(A)
    expect(h.state).toBe('needs_attention')
    expect(h.pagesUnsubscribed).toEqual([{ pageId: '10', name: 'Page 10' }])
    expect(h.problems).toEqual(['page_unsubscribed'])
  })

  it('is broken when Meta rejects the token, and records it', async () => {
    tables.meta_connections.push(connectionRow(A))
    oauthMocks.debugToken.mockResolvedValue({ is_valid: false })
    const h = await checkHealth(A)
    expect(h.state).toBe('broken')
    expect(h.problems).toContain('token_invalid')
    expect(tables.meta_connections[0]).toMatchObject({ status: 'error', last_error: expect.stringContaining('token_invalid') })
  })

  it('is unavailable when Meta cannot be reached', async () => {
    tables.meta_connections.push(connectionRow(A))
    oauthMocks.debugToken.mockRejectedValue(new MetaApiError('down', { code: 2, httpStatus: 503 }))
    expect(await checkHealth(A)).toMatchObject({ state: 'unavailable', problems: ['meta_unavailable'] })
  })

  it('warns when a user token expires within a week', async () => {
    tables.meta_connections.push(connectionRow(A, { token_type: 'user' }))
    oauthMocks.debugToken.mockResolvedValue({
      is_valid: true,
      scopes: connectionRow(A).scopes,
      expires_at: Math.floor(Date.now() / 1000) + 2 * 24 * 3600,
    })
    expect((await checkHealth(A)).problems).toEqual(['token_expiring'])
  })
})
