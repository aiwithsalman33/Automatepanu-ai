import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchInsights,
  fetchInsightsAsync,
  fetchInsightsSync,
  leadsFromActions,
  rangeDays,
  toDbRow,
} from './insights'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

type Call = { url: URL; init: RequestInit }

function stubFetch(handler: (url: URL, init: RequestInit, n: number) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input))
      calls.push({ url, init })
      return handler(url, init, calls.length)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const auth = { accessToken: 'TOKEN', appSecret: 'secret' }

describe('leadsFromActions', () => {
  it('uses Meta’s lead total without adding its parts again', () => {
    expect(
      leadsFromActions([
        { action_type: 'lead', value: '12' },
        { action_type: 'onsite_conversion.lead_grouped', value: '9' },
        { action_type: 'offsite_conversion.fb_pixel_lead', value: '3' },
        { action_type: 'link_click', value: '200' },
      ]),
    ).toBe(12)
  })

  it('adds the parts when the total is missing, and falls back to the legacy name', () => {
    expect(
      leadsFromActions([
        { action_type: 'onsite_conversion.lead_grouped', value: '4' },
        { action_type: 'offsite_conversion.fb_pixel_lead', value: 2 },
      ]),
    ).toBe(6)
    expect(leadsFromActions([{ action_type: 'leadgen_grouped', value: '5' }])).toBe(5)
    expect(leadsFromActions([{ action_type: 'link_click', value: '5' }])).toBe(0)
    expect(leadsFromActions(undefined)).toBe(0)
  })
})

describe('toDbRow', () => {
  it('maps a Meta row and keeps only lead actions', () => {
    const row = toDbRow('acc-1', 'act_9', {
      ad_id: '77',
      ad_name: 'Ad',
      adset_id: '66',
      campaign_id: '55',
      campaign_name: 'Camp',
      account_currency: 'INR',
      spend: '123.456',
      impressions: '1000',
      clicks: '40',
      inline_link_clicks: '30',
      actions: [
        { action_type: 'lead', value: '3' },
        { action_type: 'post_engagement', value: '90' },
      ],
      attribution_setting: '7d_click_1d_view',
      date_start: '2026-11-30',
      date_stop: '2026-11-30',
    })
    expect(row).toEqual({
      account_id: 'acc-1',
      ad_account_id: 'act_9',
      date: '2026-11-30',
      campaign_id: '55',
      campaign_name: 'Camp',
      adset_id: '66',
      adset_name: null,
      ad_id: '77',
      ad_name: 'Ad',
      currency: 'INR',
      spend: 123.46,
      impressions: 1000,
      clicks: 40,
      link_clicks: 30,
      leads: 3,
      actions: [{ action_type: 'lead', value: '3' }],
      attribution_setting: '7d_click_1d_view',
    })
    expect(toDbRow('a', 'act_1', { date_start: '2026-11-30' })).toBeNull()
  })
})

describe('fetchInsightsSync', () => {
  it('asks for ad-level daily rows with unified attribution and pages through', async () => {
    const calls = stubFetch((url) =>
      url.searchParams.get('after')
        ? json({ data: [{ ad_id: '2', date_start: '2026-11-02' }] })
        : json({
            data: [{ ad_id: '1', date_start: '2026-11-01' }],
            paging: { next: 'https://graph.facebook.com/v27.0/act_1/insights?after=abc' },
          }, 200, { 'x-fb-ads-insights-throttle': '{"app_id_util_pct":10,"acc_id_util_pct":42}' }),
    )
    const out = await fetchInsightsSync('act_1', { since: '2026-11-01', until: '2026-11-03' }, auth)
    expect(out.rows.map((r) => r.ad_id)).toEqual(['1', '2'])
    expect(out.truncated).toBe(false)
    expect(out.usage.maxUtilPct).toBe(42)

    const p = calls[0].url.searchParams
    expect(calls[0].url.pathname).toMatch(/\/act_1\/insights$/)
    expect(p.get('level')).toBe('ad')
    expect(p.get('time_increment')).toBe('1')
    expect(JSON.parse(p.get('time_range')!)).toEqual({ since: '2026-11-01', until: '2026-11-03' })
    expect(p.get('use_unified_attribution_setting')).toBe('true')
    expect(p.get('fields')).toContain('attribution_setting')
    // The removed view windows are never requested.
    expect(calls[0].url.search).not.toMatch(/7d_view|28d_view/)
    expect(p.has('appsecret_proof')).toBe(true)
  })

  it('stops paging into a throttle and reports the result as truncated', async () => {
    stubFetch(() =>
      json(
        { data: [{ ad_id: '1', date_start: '2026-11-01' }], paging: { next: 'https://graph.facebook.com/v27.0/x?after=1' } },
        200,
        { 'x-business-use-case-usage': '{"1":[{"type":"ads_insights","call_count":97}]}' },
      ),
    )
    const out = await fetchInsightsSync('act_1', { since: '2026-11-01', until: '2026-11-01' }, auth)
    expect(out.truncated).toBe(true)
    expect(out.usage.maxUtilPct).toBe(97)
  })
})

describe('fetchInsightsAsync', () => {
  it('starts a report job, polls until done, then reads its rows', async () => {
    let polls = 0
    const calls = stubFetch((url, init) => {
      if (init.method === 'POST') return json({ report_run_id: '555' })
      if (url.pathname.endsWith('/555')) {
        polls++
        return json({ async_status: polls < 2 ? 'Job Running' : 'Job Completed', async_percent_completion: polls * 50 })
      }
      if (url.pathname.endsWith('/555/insights')) return json({ data: [{ ad_id: '9', date_start: '2026-09-01' }] })
      throw new Error(`unexpected ${url}`)
    })
    const sleep = vi.fn(async () => {})
    const out = await fetchInsightsAsync('act_1', { since: '2026-09-01', until: '2026-11-29' }, auth, { sleep })
    expect(out.rows).toEqual([{ ad_id: '9', date_start: '2026-09-01' }])
    expect(polls).toBe(2)
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(calls[0].url.searchParams.get('level')).toBe('ad')
  })

  it('fails on a failed job and on timeout', async () => {
    stubFetch((url, init) =>
      init.method === 'POST' ? json({ report_run_id: '1' }) : json({ async_status: 'Job Failed' }),
    )
    await expect(
      fetchInsightsAsync('act_1', { since: '2026-09-01', until: '2026-11-29' }, auth, { sleep: async () => {} }),
    ).rejects.toThrow(/failed/)

    stubFetch((url, init) =>
      init.method === 'POST' ? json({ report_run_id: '1' }) : json({ async_status: 'Job Running' }),
    )
    await expect(
      fetchInsightsAsync('act_1', { since: '2026-09-01', until: '2026-11-29' }, auth, { sleep: async () => {}, timeoutMs: 0 }),
    ).rejects.toThrow(/timed out/)
  })
})

describe('fetchInsights', () => {
  it('reads short ranges directly and long ranges as a report job', async () => {
    expect(rangeDays({ since: '2026-11-01', until: '2026-11-03' })).toBe(3)
    const calls = stubFetch(() => json({ data: [] }))
    await fetchInsights('act_1', { since: '2026-11-01', until: '2026-11-03' }, auth)
    expect(calls[0].init.method ?? 'GET').toBe('GET')

    const asyncCalls = stubFetch((url, init) =>
      init.method === 'POST'
        ? json({ report_run_id: '2' })
        : url.pathname.endsWith('/2')
          ? json({ async_status: 'Job Completed' })
          : json({ data: [] }),
    )
    await fetchInsights('act_1', { since: '2026-09-01', until: '2026-11-29' }, auth, { sleep: async () => {} })
    expect(asyncCalls[0].init.method).toBe('POST')
  })
})
