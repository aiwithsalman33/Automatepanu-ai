import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/types'
import { makeFakeDb, type Tables } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ ingest: vi.fn() }))
vi.mock('./ingest-response', async (importActual) => ({
  ...(await importActual<typeof import('./ingest-response')>()),
  ingestFormResponse: h.ingest,
}))

import { applyRetention, MAX_PURGE_ATTEMPTS, purgeDeletedFiles, retryPendingResponses } from './forms-cron'

const NOW = new Date('2026-12-08T10:00:00Z')
let tables: Tables
let db: DbClient

const row = (id: string, extra: Record<string, unknown>) => ({
  id,
  account_id: 'A',
  status: 'new',
  ingested_at: null,
  ingest_attempts: 1,
  submitted_at: '2026-12-08T09:00:00.000Z',
  ...extra,
})

beforeEach(() => {
  h.ingest.mockReset().mockResolvedValueOnce({ status: 'done' }).mockResolvedValue({ status: 'failed', error: 'x' })
  const fake = makeFakeDb({
    form_responses: [
      row('old', { submitted_at: '2026-12-08T08:00:00.000Z', account_id: 'B' }),
      row('pending', {}),
      row('fresh', { submitted_at: '2026-12-08T09:59:30.000Z' }),
      row('done', { ingested_at: '2026-12-08T09:01:00.000Z' }),
      row('spam', { status: 'spam' }),
      row('gave-up', { ingest_attempts: 5 }),
    ],
  })
  tables = fake.tables
  db = fake.db as unknown as DbClient
})

describe('retryPendingResponses', () => {
  it('retries failed responses oldest first, leaving fresh, done, spam and given-up ones alone', async () => {
    const r = await retryPendingResponses(db, { limit: 10, now: NOW })
    expect(h.ingest.mock.calls.map(([, account, id]) => [account, id])).toEqual([
      ['B', 'old'],
      ['A', 'pending'],
    ])
    expect(r).toEqual({ checked: 2, done: 1, failed: 1 })
    expect(tables.form_responses).toHaveLength(6)
  })

  it('respects the limit', async () => {
    await retryPendingResponses(db, { limit: 1, now: NOW })
    expect(h.ingest).toHaveBeenCalledTimes(1)
  })
})

describe('applyRetention', () => {
  const resp = (id: string, form: string, account: string, at: string, status = 'new') => ({
    id,
    account_id: account,
    form_id: form,
    status,
    submitted_at: at,
  })

  beforeEach(() => {
    const fake = makeFakeDb({
      forms: [
        { id: 'f30', account_id: 'A', settings: { retention_days: 30 } },
        { id: 'fkeep', account_id: 'A', settings: { retention_days: null } },
        { id: 'fnone', account_id: 'A', settings: {} },
        { id: 'fB', account_id: 'B', settings: { retention_days: 1 }, deleted_at: '2026-12-01T00:00:00Z' },
      ],
      form_responses: [
        resp('old1', 'f30', 'A', '2026-10-01T00:00:00Z'),
        resp('old2', 'f30', 'A', '2026-11-07T09:00:00Z', 'spam'),
        resp('recent', 'f30', 'A', '2026-11-20T00:00:00Z'),
        resp('ancient', 'fkeep', 'A', '2020-01-01T00:00:00Z'),
        resp('ancient2', 'fnone', 'A', '2020-01-01T00:00:00Z'),
        resp('b-old', 'fB', 'B', '2026-12-06T00:00:00Z'),
        // A row claiming form f30 but in another account is never touched.
        resp('stray', 'f30', 'B', '2020-01-01T00:00:00Z'),
      ],
    })
    tables = fake.tables
    db = fake.db as unknown as DbClient
  })

  it('deletes responses older than the form’s period, spam too, and keeps the rest', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = await applyRetention(db, { now: NOW })
    expect(tables.form_responses.map((x) => x.id).sort()).toEqual(['ancient', 'ancient2', 'recent', 'stray'])
    expect(r).toEqual({ forms: 2, deleted: 3 })
    // Ids and counts only.
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      '[forms] retention: deleted 2 response(s) of form f30 older than 30 days',
      '[forms] retention: deleted 1 response(s) of form fB older than 1 days',
    ])
    log.mockRestore()
  })

  it('stops at the per-tick limit, oldest first', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const r = await applyRetention(db, { now: NOW, limit: 1 })
    expect(r.deleted).toBe(1)
    expect(tables.form_responses.some((x) => x.id === 'old1')).toBe(false)
    expect(tables.form_responses.some((x) => x.id === 'old2')).toBe(true)
  })
})

describe('purgeDeletedFiles', () => {
  const store = { put: vi.fn(), get: vi.fn(), delete: vi.fn() }

  beforeEach(() => {
    store.delete.mockReset().mockResolvedValue(undefined)
    const fake = makeFakeDb({
      form_file_purges: [
        { id: 'p1', storage_path: 'account-A/forms/f/1.pdf', attempts: 0, created_at: '2026-12-08T09:00:00Z' },
        { id: 'p2', storage_path: 'account-A/forms/f/2.pdf', attempts: 0, created_at: '2026-12-08T09:01:00Z' },
        { id: 'p3', storage_path: 'account-B/forms/f/3.pdf', attempts: MAX_PURGE_ATTEMPTS - 1, created_at: '2026-12-08T09:02:00Z' },
      ],
    })
    tables = fake.tables
    db = fake.db as unknown as DbClient
  })

  it('removes each queued file from storage and empties the queue', async () => {
    const r = await purgeDeletedFiles(db, store, { limit: 10 })
    expect(store.delete.mock.calls.map((c) => c[1])).toEqual(['account-A/forms/f/1.pdf', 'account-A/forms/f/2.pdf', 'account-B/forms/f/3.pdf'])
    expect(store.delete.mock.calls[0][0]).toBe('form-files')
    expect(r).toEqual({ purged: 3, failed: 0, gaveUp: 0 })
    expect(tables.form_file_purges).toEqual([])
  })

  it('retries a refused file later and gives up after the last try, logging ids only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    store.delete.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('403'))
    const r = await purgeDeletedFiles(db, store)
    expect(r).toEqual({ purged: 1, failed: 1, gaveUp: 1 })
    expect(tables.form_file_purges).toEqual([expect.objectContaining({ id: 'p1', attempts: 1 })])
    expect(error.mock.calls[0][0]).toContain('purge p3')
    expect(error.mock.calls[0][0]).not.toContain('3.pdf')
    error.mockRestore()
  })

  it('waits while storage isn’t configured', async () => {
    expect(await purgeDeletedFiles(db, null)).toEqual({ purged: 0, failed: 0, gaveUp: 0 })
    expect(tables.form_file_purges).toHaveLength(3)
  })
})
