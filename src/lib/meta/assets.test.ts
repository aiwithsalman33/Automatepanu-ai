import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  listAdAccounts,
  listPages,
  pageCanReadLeads,
  pageLeadgenSubscribed,
  subscribePageToLeadgen,
  unsubscribePage,
} from './assets'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Call = { url: URL; init: RequestInit }

function stubFetch(handler: (url: URL, init: RequestInit) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input))
      calls.push({ url, init })
      return handler(url, init)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const permissionError = () => json({ error: { message: '(#200) Permission denied', code: 200 } }, 400)

describe('listAdAccounts', () => {
  it('merges me, owned and client ad accounts, dedupes, and skips edges it may not read', async () => {
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/me/adaccounts')) return json({ data: [{ id: 'act_2', name: 'Beta' }] })
      if (url.pathname.endsWith('/biz/owned_ad_accounts'))
        return json({ data: [{ id: 'act_1', name: 'Alpha' }, { id: 'act_2', name: 'Beta' }, { id: 'bogus' }] })
      if (url.pathname.endsWith('/biz/client_ad_accounts')) return permissionError()
      throw new Error(`unexpected ${url}`)
    })
    const out = await listAdAccounts({ accessToken: 'T', appSecret: 's', businessIds: ['biz'] })
    expect(out.map((a) => a.id)).toEqual(['act_1', 'act_2'])
    expect(calls).toHaveLength(3)
    expect(calls[0].url.searchParams.get('fields')).toContain('business{id,name}')
    expect(calls.every((c) => c.url.searchParams.has('appsecret_proof'))).toBe(true)
  })

  it('throws when every edge fails', async () => {
    stubFetch(() => permissionError())
    await expect(listAdAccounts({ accessToken: 'T', appSecret: 's' })).rejects.toMatchObject({ code: 200 })
  })
})

describe('listPages', () => {
  it('reads Pages with their tasks and Page tokens', async () => {
    const calls = stubFetch(() =>
      json({ data: [{ id: '10', name: 'Shop', access_token: 'PAGE', tasks: ['ADVERTISE'] }, { id: 'x' }] }),
    )
    const pages = await listPages('T', 's')
    expect(pages).toEqual([{ id: '10', name: 'Shop', access_token: 'PAGE', tasks: ['ADVERTISE'] }])
    expect(calls[0].url.pathname).toMatch(/\/me\/accounts$/)
    expect(calls[0].url.searchParams.get('fields')).toBe('id,name,access_token,tasks')
  })
})

describe('pageCanReadLeads', () => {
  it('needs ADVERTISE or MANAGE, and lets Meta decide when tasks are absent', () => {
    expect(pageCanReadLeads(['ADVERTISE'])).toBe(true)
    expect(pageCanReadLeads(['MANAGE', 'CREATE_CONTENT'])).toBe(true)
    expect(pageCanReadLeads(['MODERATE', 'ANALYZE'])).toBe(false)
    expect(pageCanReadLeads([])).toBe(true)
    expect(pageCanReadLeads(undefined)).toBe(true)
  })
})

describe('Page leadgen subscription', () => {
  it('subscribes with the Page token to the leadgen field', async () => {
    const calls = stubFetch(() => json({ success: true }))
    await subscribePageToLeadgen({ pageId: '10', pageAccessToken: 'PAGE', appSecret: 's' })
    expect(calls[0].init.method).toBe('POST')
    expect(calls[0].url.pathname).toMatch(/\/10\/subscribed_apps$/)
    expect(calls[0].url.searchParams.get('subscribed_fields')).toBe('leadgen')
    expect(new Headers(calls[0].init.headers).get('Authorization')).toBe('Bearer PAGE')
  })

  it('fails when Meta does not confirm', async () => {
    stubFetch(() => json({ success: false }))
    await expect(subscribePageToLeadgen({ pageId: '10', pageAccessToken: 'PAGE' })).rejects.toThrow(/confirm/)
  })

  it('treats an already-gone Page or dead token as unsubscribed', async () => {
    stubFetch(() => json({ error: { message: 'gone', code: 100 } }, 404))
    await expect(unsubscribePage({ pageId: '10', pageAccessToken: 'PAGE' })).resolves.toBeUndefined()
    stubFetch(() => json({ error: { message: 'expired', code: 190 } }, 400))
    await expect(unsubscribePage({ pageId: '10', pageAccessToken: 'PAGE' })).resolves.toBeUndefined()
    stubFetch(() => permissionError())
    await expect(unsubscribePage({ pageId: '10', pageAccessToken: 'PAGE' })).rejects.toMatchObject({ code: 200 })
  })

  it('checks only this app’s subscription and returns null when Meta will not say', async () => {
    stubFetch(() =>
      json({
        data: [
          { id: '999', subscribed_fields: ['leadgen'] },
          { id: '111', subscribed_fields: ['feed'] },
        ],
      }),
    )
    expect(await pageLeadgenSubscribed({ pageId: '10', pageAccessToken: 'P', appId: '111' })).toBe(false)
    stubFetch(() => json({ data: [{ id: '111', subscribed_fields: ['leadgen'] }] }))
    expect(await pageLeadgenSubscribed({ pageId: '10', pageAccessToken: 'P', appId: '111' })).toBe(true)
    stubFetch(() => permissionError())
    expect(await pageLeadgenSubscribed({ pageId: '10', pageAccessToken: 'P', appId: '111' })).toBeNull()
  })
})
