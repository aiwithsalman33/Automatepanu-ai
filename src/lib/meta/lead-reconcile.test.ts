import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/server'
import { encrypt } from '@/lib/whatsapp/encryption'
import { makeFakeDb, type Row, type Tables } from './testing/fake-db'

const h = vi.hoisted(() => ({ listPageForms: vi.fn(), listFormLeads: vi.fn(), ingestLead: vi.fn() }))
vi.mock('@/lib/db/server', () => ({ serviceDb: () => fakeDb }))
vi.mock('./leads-graph', () => ({ listPageForms: h.listPageForms, listFormLeads: h.listFormLeads }))
vi.mock('./lead-ingest', async (importActual) => ({
  ...(await importActual<typeof import('./lead-ingest')>()),
  ingestLead: h.ingestLead,
}))

import {
  BACKFILL_DAYS,
  claimPage,
  findDuePages,
  reconcilePage,
  reconcileSince,
  requestBackfill,
  retryFailedEvents,
  runLeadsReconcile,
  type DuePage,
} from './lead-reconcile'

let tables: Tables
let fakeDb: DbClient
const NOW = new Date('2026-12-03T06:00:00Z')
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString()

const page = (accountId: string, pageId: string, extra: Row = {}): Row => ({
  id: `p-${accountId}-${pageId}`,
  account_id: accountId,
  page_id: pageId,
  page_access_token: encrypt(`tok-${accountId}`),
  is_selected: true,
  leads_synced_at: null,
  leads_sync_started_at: null,
  leads_backfill_requested_at: null,
  ...extra,
})

beforeEach(() => {
  const fake = makeFakeDb({
    meta_pages: [],
    meta_connections: [
      { account_id: 'A', status: 'connected' },
      { account_id: 'B', status: 'connected' },
      { account_id: 'C', status: 'error' },
    ],
    meta_leads: [],
    meta_lead_events: [],
    meta_lead_forms: [],
  })
  tables = fake.tables
  fakeDb = fake.db
  for (const m of Object.values(h)) m.mockReset()
  h.ingestLead.mockResolvedValue({ status: 'created', leadId: 'l', contactId: null, contactCreated: false })
})

describe('reconcileSince', () => {
  it('overlaps the last run by an hour, looks back a day the first time, 90 days on backfill', () => {
    expect(reconcileSince({ leads_synced_at: minsAgo(15), leads_backfill_requested_at: null }, NOW)).toEqual({
      sinceUnix: Math.floor((NOW.getTime() - 75 * 60_000) / 1000),
      backfill: false,
    })
    expect(reconcileSince({ leads_synced_at: null, leads_backfill_requested_at: null }, NOW).sinceUnix).toBe(
      Math.floor((NOW.getTime() - 86400_000) / 1000),
    )
    expect(reconcileSince({ leads_synced_at: minsAgo(5), leads_backfill_requested_at: minsAgo(1) }, NOW)).toEqual({
      sinceUnix: Math.floor((NOW.getTime() - BACKFILL_DAYS * 86400_000) / 1000),
      backfill: true,
    })
  })
})

describe('findDuePages', () => {
  it('returns due, never-run and backfill-requested Pages of connected workspaces', async () => {
    tables.meta_pages.push(
      page('A', '1', { leads_synced_at: minsAgo(20) }), // due
      page('A', '2', { leads_synced_at: new Date(NOW.getTime() - 30_000).toISOString() }), // checked 30 s ago: not due yet
      page('A', '3'), // never run
      page('A', '4', { leads_synced_at: minsAgo(5), leads_backfill_requested_at: minsAgo(1) }), // backfill
      page('A', '5', { leads_sync_started_at: minsAgo(2) }), // someone is on it
      page('A', '6', { is_selected: false }),
      page('C', '7'), // broken connection
    )
    const due = await findDuePages(10, NOW)
    expect(due.map((p) => p.page_id).sort()).toEqual(['1', '3', '4'])
    expect((await findDuePages(10, NOW, fakeDb, 'B')).length).toBe(0)
  })
})

describe('reconcilePage', () => {
  it('ingests only leads we do not have yet and moves the watermark', async () => {
    tables.meta_pages.push(page('A', '1', { leads_synced_at: minsAgo(20) }))
    tables.meta_leads.push({ account_id: 'A', leadgen_id: '100' }, { account_id: 'B', leadgen_id: '101' })
    h.listPageForms.mockResolvedValue([{ id: '700', name: 'Kitchen', questions: [{ key: 'budget' }] }])
    h.listFormLeads.mockResolvedValue({ items: [{ id: '100' }, { id: '101' }, { id: 'x' }], truncated: false })

    const out = await reconcilePage(tables.meta_pages[0] as unknown as DuePage, { now: NOW })

    expect(out).toMatchObject({ ok: true, checked: 3, created: 1 })
    expect(h.listFormLeads).toHaveBeenCalledWith('700', 'tok-A', expect.any(Number), 5, null)
    // 100 is ours already; 101 belongs to B, so A still needs it; 'x' is not a lead id.
    expect(h.ingestLead).toHaveBeenCalledTimes(1)
    expect(h.ingestLead.mock.calls[0][0]).toMatchObject({ accountId: 'A', pageId: '1', leadgenId: '101', source: 'reconcile', lead: { id: '101' } })
    expect(tables.meta_lead_forms[0]).toMatchObject({ account_id: 'A', form_id: '700', name: 'Kitchen' })
    expect(tables.meta_pages[0]).toMatchObject({ leads_synced_at: NOW.toISOString(), leads_sync_started_at: null, leads_sync_error: null })
  })

  it('reads 90 days on a backfill and clears the request', async () => {
    tables.meta_pages.push(page('A', '1', { leads_backfill_requested_at: minsAgo(1) }))
    h.listPageForms.mockResolvedValue([{ id: '700' }])
    h.listFormLeads.mockResolvedValue({ items: [{ id: '200' }], truncated: false })
    await reconcilePage(tables.meta_pages[0] as unknown as DuePage, { now: NOW })
    expect(h.listFormLeads.mock.calls[0][3]).toBe(50)
    expect(h.ingestLead.mock.calls[0][0].source).toBe('backfill')
    expect(tables.meta_pages[0]).toMatchObject({ leads_backfill_requested_at: null, leads_backfilled_at: NOW.toISOString() })
  })

  it('records the error and keeps a pending backfill for the next run', async () => {
    tables.meta_pages.push(page('A', '1', { leads_backfill_requested_at: minsAgo(1) }))
    h.listPageForms.mockRejectedValue(Object.assign(new Error('boom'), { key: 'rate_limited' }))
    const out = await reconcilePage(tables.meta_pages[0] as unknown as DuePage, { now: NOW })
    expect(out).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(tables.meta_pages[0]).toMatchObject({ leads_sync_error: 'rate_limited', leads_backfill_requested_at: minsAgo(1) })
  })
})

describe('retryFailedEvents', () => {
  it('retries failed events older than a few minutes, under the attempt cap', async () => {
    tables.meta_lead_events.push(
      { account_id: 'A', leadgen_id: '1', page_id: '1', status: 'failed', attempts: 2, received_at: minsAgo(10), source: 'webhook' },
      { account_id: 'A', leadgen_id: '2', page_id: '1', status: 'failed', attempts: 5, received_at: minsAgo(10), source: 'webhook' },
      { account_id: 'A', leadgen_id: '3', page_id: '1', status: 'failed', attempts: 1, received_at: minsAgo(1), source: 'webhook' },
      { account_id: 'A', leadgen_id: '4', page_id: '1', status: 'processed', attempts: 1, received_at: minsAgo(10), source: 'webhook' },
    )
    expect(await retryFailedEvents({ now: NOW })).toBe(1)
    expect(h.ingestLead.mock.calls.map((c) => c[0].leadgenId)).toEqual(['1'])
  })
})

describe('claimPage', () => {
  it('takes a free or abandoned Page once, never one another tick holds', async () => {
    tables.meta_pages.push(
      page('A', '1'),
      page('A', '2', { leads_sync_started_at: minsAgo(60) }),
      page('A', '3', { leads_sync_started_at: minsAgo(1) }),
    )
    const [free, abandoned, held] = tables.meta_pages as unknown as DuePage[]
    expect(await claimPage(free, NOW, fakeDb)).toBe(true)
    expect(await claimPage(free, NOW, fakeDb)).toBe(false) // a second tick loses
    expect(await claimPage(abandoned, NOW, fakeDb)).toBe(true)
    expect(await claimPage(held, NOW, fakeDb)).toBe(false)
  })

  it("never claims another workspace's Page", async () => {
    tables.meta_pages.push(page('A', '1'))
    const other = { ...(tables.meta_pages[0] as unknown as DuePage), account_id: 'B' }
    expect(await claimPage(other, NOW, fakeDb)).toBe(false)
  })
})

describe('runLeadsReconcile / requestBackfill', () => {
  it('claims each due Page once', async () => {
    tables.meta_pages.push(page('A', '1'), page('B', '2'))
    h.listPageForms.mockResolvedValue([])
    const out = await runLeadsReconcile({ now: NOW })
    expect(out.map((r) => r.pageId).sort()).toEqual(['1', '2'])
    expect(await runLeadsReconcile({ now: NOW })).toEqual([]) // fresh now
  })

  it('backfill only touches the caller’s workspace', async () => {
    tables.meta_pages.push(page('A', '1', { leads_synced_at: minsAgo(1) }), page('B', '2', { leads_synced_at: minsAgo(1) }))
    expect(await requestBackfill('A', NOW)).toBe(1)
    expect(tables.meta_pages.map((p) => p.leads_backfill_requested_at)).toEqual([NOW.toISOString(), null])
  })
})
