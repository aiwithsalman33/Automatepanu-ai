import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbClient } from '@/lib/db/types'
import { makeFakeDb, type Tables } from '@/lib/meta/testing/fake-db'

const h = vi.hoisted(() => ({ ingest: vi.fn() }))
vi.mock('./ingest-response', async (importActual) => ({
  ...(await importActual<typeof import('./ingest-response')>()),
  ingestFormResponse: h.ingest,
}))

import { retryPendingResponses } from './forms-cron'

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
